"""Harbor agent adapters for this repository (written for it; they subclass Harbor 0.28.0's Pi agent,
`harbor.agents.installed.pi.Pi`, which is not copied).

PinnedPi  - configurations A and B: Harbor's Pi agent plus one Pi settings file (longer retries) and the
            pacer extension (spaces requests for free-tier per-minute quotas, logs per-call latency). No router.
RoutedPi  - configuration Best: PinnedPi plus the routed-harness plugin and policy, uploaded into Pi's
            global extension directory (~/.pi/agent/extensions/routed-harness) so Pi loads it on start.
The plugin writes its decision records to /logs/agent/router/, which Harbor downloads with the trial.
"""
import json
from pathlib import Path
import shutil
import tempfile

from harbor.agents.installed.pi import Pi

ROOT = Path(__file__).resolve().parent.parent
PI_HOME = "$HOME/.pi/agent"
# Same for all three configurations, so retries cannot explain a difference between them.
SETTINGS = {"retry": {"enabled": True, "maxRetries": 8, "baseDelayMs": 15000, "maxAgentDelayMs": 120000}}


class PinnedPi(Pi):
    @staticmethod
    def name() -> str:  # keep Harbor's pi name so its log and trajectory handling is unchanged
        return Pi.name()

    async def install(self, environment) -> None:
        await super().install(environment)
        await self.exec_as_agent(
            environment,
            command=f"mkdir -p {PI_HOME} && printf '%s' {json.dumps(json.dumps(SETTINGS))} > {PI_HOME}/settings.json && cat {PI_HOME}/settings.json",
        )
        # The pacer (free-tier request spacing + per-call latency log) loads in every configuration.
        await environment.upload_dir(ROOT / "harbor_adapter" / "pacer", "/tmp/pi-pacer")
        await self.exec_as_root(environment, command="chmod -R a+rX /tmp/pi-pacer && mkdir -p /logs/agent && chmod 777 /logs/agent")
        await self.exec_as_agent(environment, command=f"mkdir -p {PI_HOME}/extensions/pacer && cp -r /tmp/pi-pacer/. {PI_HOME}/extensions/pacer/")


class RoutedPi(PinnedPi):
    async def install(self, environment) -> None:
        await super().install(environment)
        with tempfile.TemporaryDirectory(prefix="routed-harness-") as tmp:
            stage = Path(tmp) / "routed-harness"
            shutil.copytree(ROOT / "plugin", stage, ignore=shutil.ignore_patterns("node_modules"))
            shutil.copy(ROOT / "policy" / "policy.json", stage / "policy.json")
            await environment.upload_dir(stage, "/tmp/routed-harness-plugin")
        await self.exec_as_root(environment, command="chmod -R a+rX /tmp/routed-harness-plugin && mkdir -p /logs/agent/router && chmod 777 /logs/agent/router")
        await self.exec_as_agent(
            environment,
            command=f"mkdir -p {PI_HOME}/extensions/routed-harness && cp -r /tmp/routed-harness-plugin/. {PI_HOME}/extensions/routed-harness/ && ls {PI_HOME}/extensions/routed-harness",
        )
