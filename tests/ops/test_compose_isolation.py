"""Static isolation checks on deploy/compose.yaml (rendered by `docker compose config`). No daemon needed."""
import json, os, subprocess, sys, tempfile, pathlib

root = pathlib.Path(__file__).resolve().parents[2]
with tempfile.TemporaryDirectory() as t:
    sec = pathlib.Path(t) / "secrets"; sec.mkdir()
    for n in ["postgres_password", "database_url", "migrator_database_url", "session_secret", "field_encryption_key", "email_code_key"]:
        (sec / n).write_text("placeholder-not-a-secret")
    env = (root / "deploy/env.example").read_text().replace(
        "MASAHA_SECRETS_DIR=/opt/codeandcanvas/apps/masaha/secrets", f"MASAHA_SECRETS_DIR={sec}")
    envf = pathlib.Path(t) / ".env"; envf.write_text(env)
    out = subprocess.run(["docker", "compose", "--env-file", str(envf), "-f", str(root / "deploy/compose.yaml"),
                          "--profile", "migrate", "config", "--format", "json"],
                         capture_output=True, text=True)
    if out.returncode:
        print(out.stderr); sys.exit(1)
    cfg = json.loads(out.stdout)

fails = []
svcs = cfg["services"]
for name, s in svcs.items():
    if s.get("ports"):
        fails.append(f"{name} publishes host ports: {s['ports']}")
    img = s.get("image", "")
    if img.endswith(":latest") or (":" not in img.split("/")[-1]):
        fails.append(f"{name} image not pinned: {img}")
    for sname, sval in (s.get("environment") or {}).items():
        if any(k in sname for k in ("PASSWORD", "SECRET", "KEY")) and not sname.endswith("_FILE"):
            fails.append(f"{name} has inline secret env {sname}")
if set(svcs["db"]["networks"]) != {"internal"}:
    fails.append(f"db networks must be internal only: {list(svcs['db']['networks'])}")
nets = cfg["networks"]
if not nets["internal"].get("internal"):
    fails.append("internal network must be internal: true")
if not nets["edge"].get("external") or nets["edge"]["name"] != "masaha-edge":
    fails.append("edge must be the external project network masaha-edge")
if cfg.get("name") != "masaha":
    fails.append("compose project name must be masaha")
for n in ("hlos", "istirdad", "nile"):
    if n in json.dumps(cfg).lower():
        fails.append(f"reference to another app found: {n}")
if fails:
    print("FAIL\n- " + "\n- ".join(fails)); sys.exit(1)
print("PASS compose isolation: no host ports, pinned images, secrets as files, db internal-only, edge=masaha-edge, no cross-app refs")
