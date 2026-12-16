# Step 4 live check (on a machine with Docker)

Docker can't run where step 4 was built, so this part was not run there. Everything below needs
Docker Engine with the compose plugin, on Linux, macOS (Docker Desktop) or WSL2.

```bash
# 1. Folders the box uses. The core runs as uid 1000.
sudo mkdir -p /opt/fraymus/core /opt/fraymus/installer /opt/fraymus/storage
sudo chown 1000:1000 /opt/fraymus/core

# 2. Build both images and start the core first, so its public key exists before the installer mounts it.
docker compose -f deploy/compose.yml build
docker compose -f deploy/compose.yml up -d core
ls /opt/fraymus/core/keys/receipts.pub
docker compose -f deploy/compose.yml up -d installer

# 3. Sign install, stop and start plans for Kiwix with the core's key, send them to the installer,
#    and check a plan signed by another key is refused.
docker exec fraymus_core node --disable-warning=ExperimentalWarning scripts/live-install-check.mts nomad_kiwix_server /opt/fraymus/storage

# 4. Kiwix answers (it serves an empty library until a ZIM file is added).
curl -sI http://127.0.0.1:8090 | head -1
docker ps --filter label=fraymus.app

# 5. The core has no Docker socket; the installer has no network.
docker inspect fraymus_core --format '{{range .Mounts}}{{.Source}} {{end}}'
docker inspect fraymus_installer --format '{{.HostConfig.NetworkMode}}'
```

What passing looks like: `install: HTTP 200, done`, `stop: HTTP 200, done`, `start: HTTP 200, done`,
`forged plan: HTTP 403, refused (...does not trust)`, an `HTTP/1.1 200` (or 302) from port 8090, no
`docker.sock` in the core's mounts, and `none` for the installer's network mode.

To remove the test app: `docker compose -p fraymus-app-nomad_kiwix_server down` (its data in
/opt/fraymus/storage/zim stays).
