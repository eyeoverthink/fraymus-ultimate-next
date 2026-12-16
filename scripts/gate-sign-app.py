"""Ask the agent-exam-platform gate for a signed PASS for one verified app. Run it yourself, with
your gate key; the box only installs an app from your repos with a PASS from a key it trusts.

  FRAYMUS_SIGNING_KEY_FILE=<your gate private key> python3 -I scripts/gate-sign-app.py \
      <agent-exam-platform checkout> <manifest.json> <exam report.json> <out gate-pass.json>

It runs the gate's own gate_check (src/fraymus/gate.py) with scope "publish", for the sha256 of
the manifest's canonical JSON (scripts/verified-app-hash.mts prints the same value). The
verification it hands the gate passes only if the exam report's signature checks out (against
public.key beside it) and the report says passed. The gate's audit line goes to a temporary file.
"""
import hashlib, json, pathlib, subprocess, sys, tempfile

platform, manifest_path, exam_path, out_path = (pathlib.Path(a).resolve() for a in sys.argv[1:5])
repo = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(platform))
from src.fraymus import gate, signing  # noqa: E402

artifact_hash = subprocess.run(
    ["node", "--disable-warning=ExperimentalWarning", str(repo / "scripts" / "verified-app-hash.mts"), str(manifest_path)],
    check=True, capture_output=True, text=True).stdout.strip()
manifest = json.loads(manifest_path.read_text())

exam_text = exam_path.read_text().rstrip("\n")
check = signing.verify_report_text(exam_text, (exam_path.parent / "public.key").read_text().strip())
exam = json.loads(exam_text)["payload"]
score = exam["score"]
verification = {
    "pass": bool(check["valid"] and score.get("passed") is True),
    "image": manifest["image"],
    "exam": {
        "name": exam["exam"], "version": exam["exam_version"],
        "agent": exam["agent"]["name"], "agent_version": exam["agent"]["version"],
        "report_sha256": hashlib.sha256(exam_text.encode()).hexdigest(),
        "report_signature": check["reason"], "report_key_id": check["key_id"],
        "passed": score.get("passed"), "tasks_passed": score.get("tasks_passed"), "tasks_total": score.get("tasks_total"),
    },
}
with tempfile.TemporaryDirectory() as tmp:
    gate.AUDIT = pathlib.Path(tmp) / "audit.log.jsonl"
    result = gate.gate_check(artifact_hash, verification, scope="publish")
if not result["pass"]:
    print("REFUSED: " + "; ".join(result["reasons"]))
    sys.exit(1)
out_path.write_text(result["report_text"] + "\n")
print(f"PASS {result['audit_id']} for {manifest['id']} ({artifact_hash}), key {result['report']['signature']['key_id']}")
