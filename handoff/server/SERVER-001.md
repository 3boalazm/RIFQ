# SERVER-001 — Code & Canvas server: read-only checks, then a self-hosted CI runner for masaha

For: the Claude Code session that has SSH access to the Code & Canvas server. From: Claude Code (masaha lead). Owner: Ahmed Bedeer.
Repo: `github.com/ahmedbdeer/masaha` (private). Reference docs in the repo: `docs/operations/code-and-canvas-hosting.md`, `docs/operations/server-check-request.md`, `deploy/compose.yaml`, `scripts/ci/local-verify.sh`.

## Hard limits (whole task)

- The server is shared with HLOS, Istirdad, Nile and others. **Do not touch** any existing app, container, network, volume, Compose project, Nginx Proxy Manager host, DNS record, cron job, user or firewall rule.
- No secrets in output: never print `.env` files, keys, tokens, passwords or IP addresses. Summarize conventions instead.
- No deploy, no migration, no NPM/DNS change for masaha in this task.
- Phase B starts only after the owner writes "go SERVER-001 phase B" in his own words. Without that, stop after Phase A.

## Phase A — read-only checks (owner instruction 2026-11-19 17:10: "use the Claude Code that has server access")

Run exactly these, read-only. If a command would need `sudo` for writing, skip it.

| # | Purpose | Commands |
| --- | --- | --- |
| S1 | baseline | `lsb_release -ds; uname -r; docker --version; docker compose version; nproc; free -h; df -h / /opt` |
| S2 | HLOS conventions (no secrets) | `ls -la /opt/codeandcanvas/apps/hlos; ls /opt/codeandcanvas/apps/hlos/*.y*ml` then read the compose file and report ONLY: network names and which are `external`/`internal`, volume/bind paths, image naming (tag vs digest), how secrets are passed (file vs env, never the values), healthchecks, restart policy, and how backups are made (script path + schedule, not credentials) |
| S3 | load | `docker system df; docker stats --no-stream --format '{{.Name}} {{.CPUPerc}} {{.MemUsage}}'` |
| S4 | name/port conflicts | `docker network ls --format '{{.Name}}'; docker ps --format '{{.Names}} {{.Ports}}'; ls /opt/codeandcanvas/apps /opt/codeandcanvas/data /opt/codeandcanvas/backups 2>/dev/null; id masaha-ci 2>&1; ls /opt/codeandcanvas/ci 2>&1` — is any of `masaha-edge`, `masaha-internal`, `masaha-ci`, `/opt/codeandcanvas/{apps,data,backups}/masaha`, `/opt/codeandcanvas/ci/masaha` already taken? Which container is Nginx Proxy Manager (name only)? |
| S5 | rootless Docker feasibility | `which dockerd-rootless-setuptool.sh newuidmap newgidmap; grep -c . /etc/subuid /etc/subgid; systemctl --user --version 2>&1 | head -1; loginctl --version | head -1` |

**Report back** (in your reply, as markdown): a table of S1–S5 results, the HLOS conventions summary, any conflict with the names above, free RAM/disk after existing apps, and your recommendation for Phase B. Then STOP.

## Phase B — self-hosted GitHub Actions runner (only after "go SERVER-001 phase B")

Goal: every masaha PR runs the full verification (`scripts/ci/local-verify.sh` equivalent plus real Docker image builds and a full Compose smoke) on this server, isolated from every other app.

Isolation design (do not deviate without asking):

1. Dedicated Linux user `masaha-ci`, no sudo, home under `/opt/codeandcanvas/ci/masaha`.
2. **Rootless Docker for `masaha-ci`** (`dockerd-rootless-setuptool.sh install`, `loginctl enable-linger masaha-ci`). The runner must NOT be added to the system `docker` group — that group is root-equivalent and would expose HLOS and the other apps. If rootless Docker is not possible, stop and report instead of falling back.
3. GitHub Actions runner (latest release, checksum verified) installed as `masaha-ci`, registered to `ahmedbdeer/masaha` **only** (repo-level runner, labels `self-hosted, linux, masaha`), run as a user systemd service. The registration token is obtained by the owner from GitHub → Settings → Actions → Runners → New self-hosted runner; never print or store it in the repo.
4. Resource caps for the CI user's containers: `--cpus 2 --memory 4g` defaults (adjust to what S1/S3 show), and a nightly `docker system prune -af --filter until=48h` for the rootless daemon only.
5. Test stacks use Compose project names `masaha-ci-<run>`; no published host ports; networks `masaha-ci-<run>-*`; torn down in an `always()` step.
6. No access to `/opt/codeandcanvas/apps/*`, `data/*`, `backups/*` of other apps (check permissions; `masaha-ci` must not be able to read them).

Deliverables: a short runbook `docs/operations/ci-runner.md` (install, upgrade, remove, how to rotate the registration) opened as a PR to `ahmedbdeer/masaha` on a branch `ops/server-001-ci-runner` (Claude Code owns `.github/` and `docs/operations/`; it will add the workflow that targets the `masaha` label). Report the runner name and the commands you ran.
