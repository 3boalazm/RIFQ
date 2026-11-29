# SERVER-001 Phase A — report (2026-11-20 ~00:40 Riyadh)

Run by the owner's server-side Claude Code session (read-only; nothing changed). Summary; no secrets or addresses.

## Findings
- Ubuntu 24.04.5, kernel 6.8; Docker 29.8.1 + Compose v5.5.1 (rootful). 8 vCPU, 31 GiB RAM (~25 GiB available), **no swap**. Disk 387 G, 109 G free (72% used).
- Load: ~1.2/8 cores busy; containers use ~5 GiB. Docker: 84 images 27.3 GB, 565 volumes 37.8 GB (18.9 reclaimable), build cache 20.4 GB.
- `deploy`: in docker group; in sudo group but sudo needs a password → every sudo step skipped.
- **No conflicts**: `masaha-edge`, `masaha-internal`, user `masaha-ci`, `/opt/codeandcanvas/{apps,data,backups}/masaha`, `/opt/codeandcanvas/ci/masaha` are all free.
- Proxy: standalone container `nginx-proxy-manager` (own Compose project), host ports 80/443/81.
- Host ports already used by others (avoid): 80, 443, 81, 3000–3009, 8080, 55432, 18300/18301/18325, 18400/18401/18425/18443. masaha publishes none (D21).
- Rootless Docker: `dockerd-rootless-setuptool.sh` present; **`uidmap` (newuidmap/newgidmap) missing**; no subuid/subgid range for masaha-ci; systemd 255 user sessions OK; AppArmor rootlesskit profile present.
- `/etc/cron.d` has docker image/builder prune jobs → masaha release images must stay referenced (or be excluded).

## HLOS conventions (to mirror)
- `<app>-edge` external network shared with the proxy; `<app>-internal` private per project; DB/Redis/migrator internal-only.
- Named volumes per project; app at `/opt/codeandcanvas/apps/<app>`, data `/data/<app>`, backups `/backups/<app>`.
- Images `${REGISTRY}/hlos-*:${IMAGE_TAG}` = git short SHA (masaha: `sha-<7>`, digest-pinned deploy is planned).
- Secrets: HLOS uses `.env` substitution (mode 600). **masaha deliberately differs**: file secrets under `/run/secrets` (D21/ops design).
- Healthchecks on web/api/db; `restart: unless-stopped`; migrator `restart: "no"`.
- Backups: deploy's crontab runs a daily backup script at 02:30.

## Phase B blockers (need the owner's sudo)
1. install `uidmap`; 2. `useradd masaha-ci` (no sudo, no docker group) + subuid/subgid range; 3. `loginctl enable-linger masaha-ci`; 4. create `/opt/codeandcanvas/ci/masaha` owned by masaha-ci.
5. Rootless and rootful daemons are separate → recommended: **rootless runner only builds/tests**; deploy stays rootful under `deploy` with `masaha-edge`/`masaha-internal` (HLOS pattern), each deploy still needing owner approval.

Status: Phase B **not approved**. Waiting for the owner.
