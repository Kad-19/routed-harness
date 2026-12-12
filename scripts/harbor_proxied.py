"""Run the harbor CLI with its registry client routed through HTTPS_PROXY.
Harbor 0.28.0 builds a bare httpx.HTTPTransport() for its API client, which ignores proxy env vars."""
import os, ssl, sys, httpx
_orig = httpx.HTTPTransport.__init__
def _init(self, *a, **kw):
    p = os.environ.get("HTTPS_PROXY") or os.environ.get("https_proxy")
    if p and "proxy" not in kw:
        kw["proxy"] = p
        ca = os.environ.get("SSL_CERT_FILE") or os.path.expanduser("~/.ccr/ca-bundle.crt")
        if os.path.exists(ca) and "verify" not in kw:
            kw["verify"] = ssl.create_default_context(cafile=ca)
    _orig(self, *a, **kw)
httpx.HTTPTransport.__init__ = _init
from harbor.cli.main import app
sys.argv[0] = "harbor"
app()
