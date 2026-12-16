"""Test fixtures made by the agent-exam-platform gate's own code, with a throwaway key.

  python3 -I scripts/make-gate-fixture.py <agent-exam-platform checkout>

Makes a fresh key pair in memory, has gate.gate_check sign two passes for the Agent Factory
manifest in catalog/verified (scope publish, and scope transmute), and writes them with the
throwaway public key to packages/core/test/fixtures/gate/. The private key is never written, so
no box trusts these passes outside the tests. They prove the core reads the gate's real format.
"""
import json, os, pathlib, subprocess, sys, tempfile

platform = pathlib.Path(sys.argv[1]).resolve()
repo = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(platform))
from src.fraymus import gate, signing  # noqa: E402

out = repo / "packages" / "core" / "test" / "fixtures" / "gate"
out.mkdir(parents=True, exist_ok=True)
manifest = repo / "catalog" / "verified" / "nomad_agent_factory" / "manifest.json"
h = subprocess.run(["node", "--disable-warning=ExperimentalWarning", str(repo / "scripts" / "verified-app-hash.mts"), str(manifest)],
                   check=True, capture_output=True, text=True).stdout.strip()
priv, pub = signing.generate_keypair()
os.environ["FRAYMUS_SIGNING_KEY"] = priv
verification = {"pass": True, "fixture": "throwaway test key; not a real exam"}
with tempfile.TemporaryDirectory() as tmp:
    gate.AUDIT = pathlib.Path(tmp) / "audit.log.jsonl"
    for scope, name in (("publish", "agent-factory.pass.json"), ("transmute", "agent-factory.transmute.json")):
        r = gate.gate_check("sha256:" + h if scope == "publish" else h, verification, scope=scope)
        assert r["pass"], r["reasons"]
        (out / name).write_text(r["report_text"] + "\n")
(out / "test-gate.pub").write_text(pub + "\n")
del os.environ["FRAYMUS_SIGNING_KEY"]
print(f"wrote {out} for {h}")
