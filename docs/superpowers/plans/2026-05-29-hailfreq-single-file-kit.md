# Hailfreq Server Kit — Single-File Deployment Plan (Plan 10)

> Historical plan. The standalone kit now uses an archive with multiple files. Use the [server guide](../../../server/README.md) for current instructions.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the current multi-file template-rendering kit with a single `compose.yml` that bundles all service configs inline + auto-generates secrets on first run. Operator's full deploy becomes: download one compose.yml, create a 4-line `.env`, run `docker compose up -d`. No `git clone`, no `setup.sh`, no template files.

**Architecture:** All service configs (Caddyfile, livekit.yaml, turnserver.conf, log.config, homeserver.yaml) move into top-level `configs:` blocks in compose.yml with `content: |` inline. Compose v2 substitutes `${VAR}` from `.env` at parse time, so the configs are operator-specific without per-deployment files. A short-lived `bootstrap` Alpine container runs on first start, generates 7 cryptographic secrets via `openssl rand`, writes them to a `hailfreq-secrets` Docker volume. Postgres consumes its secret via the standard `POSTGRES_PASSWORD_FILE`. Synapse uses a custom entrypoint script (also inline) that reads secrets from `/run/secrets/`, renders the final homeserver.yaml, then exec's `/start.py`. livekit-auth and coturn similarly source secrets from the shared volume. The result is a single compose.yml that the operator never needs to edit — only `.env`.

**Tech Stack:** Docker Compose v2 (or podman-compose with the equivalent feature set). Inline configs with `content: |`. Docker secrets via shared volume + `*_FILE` env conventions. No new code in any service container — just config and entrypoint wiring.

**Out of scope:**
- Migration of an existing installation (this plan covered fresh deployments only)
- macOS support (out of scope per project, doesn't affect deployment kit)
- A web UI for first-run config (operator still edits .env in their shell)
- Auto-update of the running stack on new image release (operators run `docker compose pull && up -d` manually)

**Backwards compatibility:**
- Existing v0.2 deployments continue to run as-is (the v0.2 compose.yml + templates still exist in the v0.2.0 git tag)
- This design targeted new installations. No automatic migration path.
- Documented: operators with running v0.2 stacks should stay on v0.2 unless they want to redeploy from scratch.

**Test environment:** Use a separate, disposable environment. Keep existing installations untouched.

---

## Phase A — Inline simple configs (Caddy, LiveKit, coturn, log.config)

### Task 1: Inline Caddyfile into compose.yml

**Files:**
- Modify: `server/compose.yml`

Compose v2's top-level `configs:` block accepts inline `content: |` with env var substitution at parse time. Caddy reads its config from `/etc/caddy/Caddyfile` — we mount the inline config there.

- [ ] **Step 1: Read the current Caddyfile.template + existing compose caddy service**

```bash
cat /home/shreen/code/tactical-radio/server/Caddyfile.template
sed -n '/^  caddy:/,/^  [a-z]/p' /home/shreen/code/tactical-radio/server/compose.yml | head -30
```

Note the current bind-mount: `./Caddyfile:/etc/caddy/Caddyfile:ro`. That goes away.

- [ ] **Step 2: Add `caddyfile` to a new top-level `configs:` section in compose.yml**

If `configs:` doesn't exist at the top level, add it. Append the Caddyfile content from the template (substituting nothing — Compose handles `${HAILFREQ_DOMAIN}` etc. at parse time):

```yaml
configs:
  caddyfile:
    content: |
      {
        email ${HAILFREQ_ADMIN_EMAIL}
      }

      ${HAILFREQ_DOMAIN} {
        handle /.well-known/matrix/client {
          header Content-Type application/json
          header Access-Control-Allow-Origin *
          respond `{"m.homeserver":{"base_url":"https://${HAILFREQ_SERVER_HOSTNAME}"}}`
        }
        handle /.well-known/matrix/server {
          header Content-Type application/json
          respond `{"m.server":"${HAILFREQ_SERVER_HOSTNAME}:443"}`
        }
        handle /_matrix/* {
          reverse_proxy synapse:8008
        }
        handle /_synapse/* {
          reverse_proxy synapse:8008
        }
        handle {
          respond "Hailfreq — use a Matrix client and enter ${HAILFREQ_DOMAIN} as the server URL." 200
        }
        encode gzip
      }

      ${HAILFREQ_SERVER_HOSTNAME} {
        handle /_matrix/* {
          reverse_proxy synapse:8008
        }
        handle /_synapse/* {
          reverse_proxy synapse:8008
        }
        handle /lk-auth/* {
          uri strip_prefix /lk-auth
          reverse_proxy livekit-auth:8088
        }
        handle /livekit/* {
          uri strip_prefix /livekit
          reverse_proxy host.docker.internal:7880
        }
        handle {
          respond "Hailfreq server." 200
        }
        encode gzip
        log {
          output stdout
          format console
        }
      }
```

- [ ] **Step 3: Modify the `caddy` service to use the inline config and drop the bind-mount**

```yaml
  caddy:
    image: docker.io/caddy:2-alpine
    container_name: hailfreq-caddy
    restart: unless-stopped
    depends_on:
      synapse:
        condition: service_healthy
    ports:
      - "80:80"
      - "443:443"
    environment:
      HAILFREQ_DOMAIN: ${HAILFREQ_DOMAIN:?HAILFREQ_DOMAIN not set}
      HAILFREQ_SERVER_HOSTNAME: ${HAILFREQ_SERVER_HOSTNAME:?HAILFREQ_SERVER_HOSTNAME not set}
      HAILFREQ_ADMIN_EMAIL: ${HAILFREQ_ADMIN_EMAIL:?HAILFREQ_ADMIN_EMAIL not set}
    configs:
      - source: caddyfile
        target: /etc/caddy/Caddyfile
    volumes:
      - caddy_data:/data
      - caddy_config:/config
    extra_hosts:
      - "host.docker.internal:host-gateway"
    networks:
      - hailfreq
```

The bind-mount `- ./Caddyfile:/etc/caddy/Caddyfile:ro` is removed; the inline config replaces it.

- [ ] **Step 4: Verify with a dry-run config check**

```bash
cd /home/shreen/code/tactical-radio/server
HAILFREQ_DOMAIN=test.example HAILFREQ_SERVER_HOSTNAME=server.test.example HAILFREQ_ADMIN_EMAIL=admin@test.example HAILFREQ_PUBLIC_IP=1.2.3.4 POSTGRES_PASSWORD=x SYNAPSE_REGISTRATION_SHARED_SECRET=x LIVEKIT_API_KEY=x LIVEKIT_API_SECRET=x TURN_SHARED_SECRET=x \
  docker compose config 2>&1 | head -50 || \
HAILFREQ_DOMAIN=test.example HAILFREQ_SERVER_HOSTNAME=server.test.example HAILFREQ_ADMIN_EMAIL=admin@test.example HAILFREQ_PUBLIC_IP=1.2.3.4 POSTGRES_PASSWORD=x SYNAPSE_REGISTRATION_SHARED_SECRET=x LIVEKIT_API_KEY=x LIVEKIT_API_SECRET=x TURN_SHARED_SECRET=x \
  podman-compose config 2>&1 | head -50
```

Expected: shows `configs:` section with caddyfile resolved with placeholder env values. Caddy service shows the config mount target `/etc/caddy/Caddyfile`.

- [ ] **Step 5: Commit**

```bash
cd /home/shreen/code/tactical-radio
git add server/compose.yml
git commit -m "kit: inline Caddyfile into compose.yml via configs block"
```

---

### Task 2: Inline livekit.yaml into compose.yml

**Files:**
- Modify: `server/compose.yml`

LiveKit reads its config from `/etc/livekit.yaml`. Same pattern as Caddy.

- [ ] **Step 1: Read the current livekit.yaml.template**

```bash
cat /home/shreen/code/tactical-radio/server/livekit/livekit.yaml.template
```

- [ ] **Step 2: Add to the `configs:` section in compose.yml**

```yaml
configs:
  # ... caddyfile (from Task 1) ...

  livekit_yaml:
    content: |
      port: 7880
      bind_addresses:
        - ""
      rtc:
        tcp_port: 7881
        udp_port: 7882
        use_external_ip: true
        node_ip: ${HAILFREQ_PUBLIC_IP}
        port_range_start: 50000
        port_range_end: 60000
      keys:
        ${LIVEKIT_API_KEY}: ${LIVEKIT_API_SECRET}
      logging:
        json: false
        level: info
      turn:
        enabled: true
        domain: ${HAILFREQ_SERVER_HOSTNAME}
        tls_port: 5349
        udp_port: 3478
        external_tls: false
        relay_range_start: 49152
        relay_range_end: 49999
```

Adapt the actual content from the existing template if it differs.

- [ ] **Step 3: Update the `livekit` service to use the inline config**

```yaml
  livekit:
    image: docker.io/livekit/livekit-server:v1.7
    container_name: hailfreq-livekit
    restart: unless-stopped
    command: --config /etc/livekit.yaml
    network_mode: host
    configs:
      - source: livekit_yaml
        target: /etc/livekit.yaml
    healthcheck:
      test: ["CMD", "wget", "-qO-", "http://localhost:7880/"]
      interval: 15s
      timeout: 5s
      retries: 6
      start_period: 20s
```

The bind-mount `- ./livekit/livekit.yaml:/etc/livekit.yaml:ro` is removed.

- [ ] **Step 4: Verify build + commit**

```bash
cd /home/shreen/code/tactical-radio
git add server/compose.yml
git commit -m "kit: inline livekit.yaml into compose.yml via configs block"
```

---

### Task 3: Inline turnserver.conf into compose.yml

**Files:**
- Modify: `server/compose.yml`

- [ ] **Step 1: Read the current turnserver.conf.template**

```bash
cat /home/shreen/code/tactical-radio/server/coturn/turnserver.conf.template
```

- [ ] **Step 2: Add to the `configs:` section**

```yaml
configs:
  # ... existing ...

  turnserver_conf:
    content: |
      listening-port=3478
      tls-listening-port=5349
      external-ip=${HAILFREQ_PUBLIC_IP}

      min-port=49152
      max-port=49999

      realm=${HAILFREQ_SERVER_HOSTNAME}
      server-name=${HAILFREQ_SERVER_HOSTNAME}

      use-auth-secret
      static-auth-secret=${TURN_SHARED_SECRET}

      no-cli
      no-loopback-peers
      no-multicast-peers
      no-tlsv1
      no-tlsv1_1
      pidfile=/var/run/turnserver.pid
      log-file=stdout
      verbose
```

Adapt to the actual content of the template.

- [ ] **Step 3: Update the `coturn` service**

```yaml
  coturn:
    image: docker.io/coturn/coturn:4.6
    container_name: hailfreq-coturn
    restart: unless-stopped
    network_mode: host
    configs:
      - source: turnserver_conf
        target: /etc/coturn/turnserver.conf
    command: ["-c", "/etc/coturn/turnserver.conf"]
    healthcheck:
      test: ["CMD-SHELL", "pidof turnserver"]
      interval: 30s
      timeout: 5s
      retries: 3
```

- [ ] **Step 4: Commit**

```bash
cd /home/shreen/code/tactical-radio
git add server/compose.yml
git commit -m "kit: inline turnserver.conf into compose.yml via configs block"
```

---

## Phase B — Bootstrap secrets container

### Task 4: Add bootstrap service that generates 7 cryptographic secrets

**Files:**
- Modify: `server/compose.yml`

The bootstrap container runs once on first start, generates secrets to a shared `hailfreq-secrets` volume. Subsequent runs detect the secrets already exist and exit cleanly.

- [ ] **Step 1: Add `bootstrap` service and `hailfreq-secrets` volume**

In `compose.yml`, at the top of the `services:` section:

```yaml
  bootstrap:
    image: docker.io/alpine:3.22
    container_name: hailfreq-bootstrap
    restart: "no"
    volumes:
      - hailfreq-secrets:/secrets
    command:
      - sh
      - -c
      - |
        set -e
        if [ -f /secrets/.bootstrap-complete ]; then
          echo "→ Secrets already generated, skipping bootstrap"
          exit 0
        fi
        echo "→ Generating secrets..."
        apk add --quiet --no-cache openssl
        for s in postgres_password synapse_registration_shared_secret synapse_macaroon_secret synapse_form_secret livekit_api_key livekit_api_secret turn_shared_secret; do
          openssl rand -hex 32 > /secrets/$$s
          chmod 600 /secrets/$$s
        done
        touch /secrets/.bootstrap-complete
        echo "→ Generated 7 secrets in /secrets"
    networks:
      - hailfreq
```

And add the volume to the `volumes:` top-level section:

```yaml
volumes:
  postgres_data:
  synapse_data:
  caddy_data:
  caddy_config:
  hailfreq-secrets:
```

(`$$s` is needed because compose treats `$` specially; doubled `$$` becomes literal `$s` in the shell.)

- [ ] **Step 2: Test the bootstrap container in isolation**

```bash
cd /tmp && cat > /tmp/test-bootstrap-compose.yml <<'EOF'
services:
  bootstrap:
    image: docker.io/alpine:3.22
    volumes:
      - test-secrets:/secrets
    command:
      - sh
      - -c
      - |
        apk add --quiet --no-cache openssl
        for s in postgres_password synapse_registration_shared_secret; do
          openssl rand -hex 32 > /secrets/$$s
          chmod 600 /secrets/$$s
        done
        touch /secrets/.bootstrap-complete
        ls -la /secrets

volumes:
  test-secrets:
EOF
docker compose -f /tmp/test-bootstrap-compose.yml up bootstrap 2>&1 | tail -10 || \
podman compose -f /tmp/test-bootstrap-compose.yml up bootstrap 2>&1 | tail -10
docker compose -f /tmp/test-bootstrap-compose.yml down -v 2>&1 | tail -3 || \
podman compose -f /tmp/test-bootstrap-compose.yml down -v 2>&1 | tail -3
rm /tmp/test-bootstrap-compose.yml
```

Expected: shows ".bootstrap-complete", postgres_password, synapse_registration_shared_secret files with 0600 perms.

- [ ] **Step 3: Commit**

```bash
cd /home/shreen/code/tactical-radio
git add server/compose.yml
git commit -m "kit: bootstrap container auto-generates 7 secrets to hailfreq-secrets volume on first run"
```

---

## Phase C — Synapse inline config + entrypoint wrapper

### Task 5: Inline synapse log.config into compose.yml

**Files:**
- Modify: `server/compose.yml`

- [ ] **Step 1: Read the current log.config**

```bash
cat /home/shreen/code/tactical-radio/server/synapse/log.config
```

- [ ] **Step 2: Add to configs block**

```yaml
configs:
  # ... existing ...

  synapse_log_config:
    content: |
      version: 1
      formatters:
        precise:
          format: '%(asctime)s - %(name)s - %(lineno)d - %(levelname)s - %(request)s - %(message)s'
      handlers:
        console:
          class: logging.StreamHandler
          formatter: precise
      loggers:
        synapse.storage.SQL:
          level: WARNING
      root:
        level: INFO
        handlers: [console]
      disable_existing_loggers: false
```

Adapt from the actual file contents.

- [ ] **Step 3: Commit (we'll wire it up in Task 7 with the homeserver.yaml)**

```bash
cd /home/shreen/code/tactical-radio
git add server/compose.yml
git commit -m "kit: inline synapse log.config into compose.yml"
```

---

### Task 6: Inline homeserver.yaml template into compose.yml

**Files:**
- Modify: `server/compose.yml`

The homeserver.yaml is the biggest config (~120 lines). It references secrets that exist in `/run/secrets/` at runtime. We make it a template with `${VAR}` placeholders that an entrypoint script will substitute via `envsubst`.

- [ ] **Step 1: Read the current homeserver.yaml.template**

```bash
cat /home/shreen/code/tactical-radio/server/synapse/homeserver.yaml.template
```

- [ ] **Step 2: Add as inline config with secret-aware env var references**

```yaml
configs:
  # ... existing ...

  synapse_homeserver_yaml_template:
    content: |
      server_name: "${HAILFREQ_DOMAIN}"
      public_baseurl: "https://${HAILFREQ_SERVER_HOSTNAME}/"
      pid_file: /data/homeserver.pid
      web_client_location: ""
      serve_server_wellknown: true

      listeners:
        - port: 8008
          tls: false
          type: http
          x_forwarded: true
          resources:
            - names: [client, federation]
              compress: false

      database:
        name: psycopg2
        args:
          user: synapse
          password: $${POSTGRES_PASSWORD}
          host: postgres
          database: synapse
          cp_min: 5
          cp_max: 10

      log_config: /data/log.config

      media_store_path: /data/media_store
      registration_shared_secret: "$${REGISTRATION_SHARED_SECRET}"
      macaroon_secret_key: "$${MACAROON_SECRET_KEY}"
      form_secret: "$${FORM_SECRET}"
      report_stats: false
      signing_key_path: /data/signing.key
      trusted_key_servers: []
      suppress_key_server_warning: true

      enable_registration: false
      enable_registration_without_verification: false
      registration_requires_token: false

      password_config:
        enabled: true

      oidc_providers:
        []

      rc_login:
        address:
          per_second: 0.17
          burst_count: 3
        account:
          per_second: 0.17
          burst_count: 3
        failed_attempts:
          per_second: 0.17
          burst_count: 3

      turn_uris:
        - "turn:${HAILFREQ_SERVER_HOSTNAME}:3478?transport=udp"
        - "turn:${HAILFREQ_SERVER_HOSTNAME}:3478?transport=tcp"
        - "turns:${HAILFREQ_SERVER_HOSTNAME}:5349?transport=tcp"
      turn_shared_secret: "$${TURN_SHARED_SECRET}"
      turn_user_lifetime: 86400000
      turn_allow_guests: false
```

Notes on the substitution:
- `${HAILFREQ_DOMAIN}` (single dollar) is substituted by Docker Compose at parse time using `.env`. The container sees `rpk.chat` directly.
- `$${POSTGRES_PASSWORD}` (escaped double dollar) becomes `${POSTGRES_PASSWORD}` in the rendered template inside the container, and the entrypoint script's `envsubst` substitutes it from the secret at startup.
- CitizenID OIDC (originally conditional in setup.sh) is left as an empty array `[]` here. A future task can re-introduce conditional OIDC; in this design the user can edit the template via override.

- [ ] **Step 3: Commit (wiring in Task 7)**

```bash
cd /home/shreen/code/tactical-radio
git add server/compose.yml
git commit -m "kit: inline synapse homeserver.yaml template into compose.yml"
```

---

### Task 7: Synapse custom entrypoint that reads secrets + renders config

**Files:**
- Modify: `server/compose.yml`

The entrypoint script reads all 5 secrets needed by Synapse from `/run/secrets/`, exports them as env vars, runs `envsubst` over the template to produce the final homeserver.yaml, then exec's the original Synapse entrypoint.

- [ ] **Step 1: Add the entrypoint config**

```yaml
configs:
  # ... existing ...

  synapse_entrypoint:
    content: |
      #!/bin/sh
      set -e
      echo "→ Loading secrets from /run/secrets/"
      export POSTGRES_PASSWORD=$$(cat /run/secrets/postgres_password)
      export REGISTRATION_SHARED_SECRET=$$(cat /run/secrets/synapse_registration_shared_secret)
      export MACAROON_SECRET_KEY=$$(cat /run/secrets/synapse_macaroon_secret)
      export FORM_SECRET=$$(cat /run/secrets/synapse_form_secret)
      export TURN_SHARED_SECRET=$$(cat /run/secrets/turn_shared_secret)
      echo "→ Rendering homeserver.yaml from template"
      envsubst < /config/homeserver.yaml.template > /data/homeserver.yaml
      cp /config/log.config /data/log.config
      echo "→ Starting Synapse"
      exec /start.py
```

- [ ] **Step 2: Update synapse service to use the entrypoint + load configs + mount secrets**

Replace the existing synapse service block:

```yaml
  synapse:
    image: docker.io/matrixdotorg/synapse:v1.122.0
    container_name: hailfreq-synapse
    restart: unless-stopped
    depends_on:
      postgres:
        condition: service_healthy
      bootstrap:
        condition: service_completed_successfully
    entrypoint: ["/config/entrypoint.sh"]
    configs:
      - source: synapse_entrypoint
        target: /config/entrypoint.sh
        mode: 0755
      - source: synapse_homeserver_yaml_template
        target: /config/homeserver.yaml.template
      - source: synapse_log_config
        target: /config/log.config
    volumes:
      - synapse_data:/data
      - hailfreq-secrets:/run/secrets:ro
    healthcheck:
      test: ["CMD", "curl", "-fSs", "http://localhost:8008/health"]
      interval: 15s
      timeout: 5s
      retries: 6
      start_period: 30s
    networks:
      - hailfreq
```

The bind-mounts `./synapse/homeserver.yaml` and `./synapse/log.config` are replaced by the configs. `hailfreq-secrets` is mounted read-only at `/run/secrets`.

- [ ] **Step 3: Add Synapse to ensure `envsubst` is available**

The matrixdotorg/synapse image is debian-based and has `gettext-base` (which provides envsubst) installed. Verify:

```bash
docker run --rm docker.io/matrixdotorg/synapse:v1.122.0 sh -c 'which envsubst'
```

Expected: `/usr/bin/envsubst`. If not present, the entrypoint can be extended with `apt-get install -y gettext-base` before the envsubst call.

- [ ] **Step 4: Commit**

```bash
cd /home/shreen/code/tactical-radio
git add server/compose.yml
git commit -m "kit: synapse custom entrypoint reads secrets + renders homeserver.yaml at startup"
```

---

### Task 8: Postgres reads its password via POSTGRES_PASSWORD_FILE

**Files:**
- Modify: `server/compose.yml`

The official postgres image natively supports `POSTGRES_PASSWORD_FILE` pointing at a secret file. No custom entrypoint needed.

- [ ] **Step 1: Update postgres service**

Replace the existing postgres service block:

```yaml
  postgres:
    image: docker.io/postgres:16-alpine
    container_name: hailfreq-postgres
    restart: unless-stopped
    depends_on:
      bootstrap:
        condition: service_completed_successfully
    environment:
      POSTGRES_USER: synapse
      POSTGRES_PASSWORD_FILE: /run/secrets/postgres_password
      POSTGRES_DB: synapse_init
    volumes:
      - postgres_data:/var/lib/postgresql/data
      - hailfreq-secrets:/run/secrets:ro
    configs:
      - source: postgres_init_db
        target: /docker-entrypoint-initdb.d/10-init-synapse.sh
        mode: 0755
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U synapse -d synapse"]
      interval: 10s
      timeout: 5s
      retries: 6
    networks:
      - hailfreq
```

- [ ] **Step 2: Inline the init-db.sh script**

```yaml
configs:
  # ... existing ...

  postgres_init_db:
    content: |
      #!/bin/sh
      set -e
      psql -v ON_ERROR_STOP=1 --username "$$POSTGRES_USER" --dbname "$$POSTGRES_DB" <<-EOSQL
        CREATE DATABASE synapse
          WITH ENCODING 'UTF8'
          LC_COLLATE='C'
          LC_CTYPE='C'
          TEMPLATE=template0
          OWNER=synapse;
      EOSQL
```

Adapt to the actual content of `server/synapse/init-db.sh`.

- [ ] **Step 3: Commit**

```bash
cd /home/shreen/code/tactical-radio
git add server/compose.yml
git commit -m "kit: postgres uses POSTGRES_PASSWORD_FILE + inline init-db.sh"
```

---

### Task 9: livekit-auth reads secrets from the shared volume

**Files:**
- Modify: `server/livekit-auth/src/index.ts` (read secrets from files)
- Modify: `server/compose.yml`

livekit-auth currently reads `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET` as env vars from compose. We change it to read from `/run/secrets/livekit_api_key` and `/run/secrets/livekit_api_secret` so it matches the secrets volume pattern.

- [ ] **Step 1: Update livekit-auth's source to read secrets from files**

Read `server/livekit-auth/src/index.ts`. Find where `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET` are accessed (likely via `process.env.LIVEKIT_API_KEY`).

Add at the top of the file:

```ts
import fs from "node:fs";

function readSecret(name: string, envFallback: string): string {
  const filePath = `/run/secrets/${name}`;
  if (fs.existsSync(filePath)) {
    return fs.readFileSync(filePath, "utf-8").trim();
  }
  const env = process.env[envFallback];
  if (env) return env;
  throw new Error(`Secret ${name} not available — checked ${filePath} and env ${envFallback}`);
}

const LIVEKIT_API_KEY = readSecret("livekit_api_key", "LIVEKIT_API_KEY");
const LIVEKIT_API_SECRET = readSecret("livekit_api_secret", "LIVEKIT_API_SECRET");
```

Replace references to `process.env.LIVEKIT_API_KEY` with `LIVEKIT_API_KEY` (the constant). Same for API_SECRET.

- [ ] **Step 2: Update compose.yml for livekit-auth**

```yaml
  livekit-auth:
    image: ${LIVEKIT_AUTH_IMAGE:-ghcr.io/hailingfrequency/livekit-auth:latest}
    container_name: hailfreq-livekit-auth
    restart: unless-stopped
    depends_on:
      synapse:
        condition: service_healthy
      bootstrap:
        condition: service_completed_successfully
    environment:
      PORT: "8088"
      SYNAPSE_URL: "http://synapse:8008"
      LIVEKIT_URL: "wss://${HAILFREQ_SERVER_HOSTNAME}/livekit"
    volumes:
      - hailfreq-secrets:/run/secrets:ro
    healthcheck:
      test: ["CMD", "wget", "-qO-", "http://localhost:8088/health"]
      interval: 15s
      timeout: 5s
      retries: 6
      start_period: 10s
    networks:
      - hailfreq
```

`LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET` are removed from the environment block — the source now reads from `/run/secrets/`.

- [ ] **Step 3: Rebuild the livekit-auth image so the new source is in the GHCR image**

Commit triggers the publish-livekit-auth.yml workflow, which builds + pushes a new `:latest`. Use a separate release tag for a versioned image.

```bash
cd /home/shreen/code/tactical-radio
git add server/livekit-auth/src/index.ts server/compose.yml
git commit -m "kit(livekit-auth): read API key/secret from /run/secrets/ with env fallback"
git push origin master
```

Wait for the workflow to complete (`gh run watch`).

---

## Phase D — Docker Hub publish

### Task 10: Add Docker Hub push to the publish-livekit-auth workflow

**Files:**
- Modify: `.github/workflows/publish-livekit-auth.yml`

Adds a parallel push to Docker Hub so operators can also pull from `docker.io/hailfreq/lk-auth`. Note the name is `lk-auth` (not `livekit-auth`) per the earlier discussion — short, matches the URL path.

**Pre-requisites the operator must complete first:**
1. Create Docker Hub account or `hailfreq` org
2. Create `hailfreq/lk-auth` public repository on Docker Hub
3. Generate Docker Hub access token (Read/Write/Delete scope)
4. Add GitHub repository secrets: `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN`

- [ ] **Step 1: Update the workflow to push to both registries**

```yaml
name: Publish livekit-auth image

on:
  push:
    branches: [master]
    paths:
      - 'server/livekit-auth/**'
      - '.github/workflows/publish-livekit-auth.yml'
    tags:
      - 'v*'
  workflow_dispatch:

env:
  GHCR_IMAGE: ghcr.io/${{ github.repository_owner }}/livekit-auth
  DOCKERHUB_IMAGE: hailfreq/lk-auth

jobs:
  build-and-push:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      packages: write
    steps:
      - name: Checkout
        uses: actions/checkout@v4

      - name: Log in to GHCR
        uses: docker/login-action@v3
        with:
          registry: ghcr.io
          username: ${{ github.actor }}
          password: ${{ secrets.GITHUB_TOKEN }}

      - name: Log in to Docker Hub
        if: ${{ env.DOCKERHUB_USERNAME != '' }}
        uses: docker/login-action@v3
        with:
          username: ${{ secrets.DOCKERHUB_USERNAME }}
          password: ${{ secrets.DOCKERHUB_TOKEN }}

      - name: Extract image metadata
        id: meta
        uses: docker/metadata-action@v5
        with:
          images: |
            ${{ env.GHCR_IMAGE }}
            ${{ env.DOCKERHUB_IMAGE }}
          tags: |
            type=raw,value=latest,enable=${{ github.ref == 'refs/heads/master' }}
            type=ref,event=tag
            type=semver,pattern={{version}}
            type=semver,pattern={{major}}.{{minor}}
            type=sha,format=short

      - name: Set up Docker Buildx
        uses: docker/setup-buildx-action@v3

      - name: Build and push
        uses: docker/build-push-action@v5
        with:
          context: ./server/livekit-auth
          file: ./server/livekit-auth/Dockerfile
          push: true
          tags: ${{ steps.meta.outputs.tags }}
          labels: ${{ steps.meta.outputs.labels }}
          cache-from: type=gha
          cache-to: type=gha,mode=max
```

The `if: ${{ env.DOCKERHUB_USERNAME != '' }}` guard on the Docker Hub login step skips Docker Hub push when the secrets aren't configured — useful for forks.

Wait, `env.DOCKERHUB_USERNAME` in this context refers to the workflow env, not the secret. To conditionally skip when secrets aren't set, use `if: ${{ secrets.DOCKERHUB_USERNAME != '' }}` instead. But secrets in `if:` need to go through an env var first. Cleaner: just always try, and let the step fail gracefully if secrets aren't set. Or use the documented pattern: pass secrets through a job-level env and check.

Simplest approach: don't make it conditional in the workflow. If secrets aren't configured, the login step fails and the workflow fails. For our case (rocked secrets), that's correct behavior.

```yaml
      - name: Log in to Docker Hub
        uses: docker/login-action@v3
        with:
          username: ${{ secrets.DOCKERHUB_USERNAME }}
          password: ${{ secrets.DOCKERHUB_TOKEN }}
```

(No conditional.)

- [ ] **Step 2: Update compose.yml to default to Docker Hub**

Once the image is on Docker Hub, switch the default in compose.yml:

```yaml
  livekit-auth:
    image: ${LIVEKIT_AUTH_IMAGE:-docker.io/hailfreq/lk-auth:latest}
```

Comment near the line:
```yaml
    # Defaults to docker.io/hailfreq/lk-auth — operators can override:
    #   LIVEKIT_AUTH_IMAGE=ghcr.io/hailingfrequency/livekit-auth:latest  (alternate registry)
    #   LIVEKIT_AUTH_IMAGE=hailfreq/lk-auth:local                          (local build)
```

- [ ] **Step 3: Commit + push (triggers a workflow that publishes to both registries on success)**

```bash
cd /home/shreen/code/tactical-radio
git add .github/workflows/publish-livekit-auth.yml server/compose.yml
git commit -m "kit(ci): publish livekit-auth to Docker Hub (hailfreq/lk-auth) alongside GHCR"
git push origin master
```

- [ ] **Step 4: Verify both registries received the image**

```bash
docker pull docker.io/hailfreq/lk-auth:latest
docker pull ghcr.io/hailingfrequency/livekit-auth:latest
```

Both should pull successfully.

---

## Phase E — Documentation + smoke test

### Task 11: Update server/README.md for the single-file model

**Files:**
- Modify: `server/README.md`

- [ ] **Step 1: Replace the quick start section**

```markdown
## Quick start

Download the compose.yml and create a 4-line .env:

\`\`\`bash
mkdir -p ~/hailfreq && cd ~/hailfreq
curl -L https://github.com/HailingFrequency/hailfreq/releases/latest/download/compose.yml -o compose.yml

cat > .env <<EOF
HAILFREQ_DOMAIN=your-domain.com
HAILFREQ_SERVER_HOSTNAME=server.your-domain.com
HAILFREQ_ADMIN_EMAIL=you@your-domain.com
HAILFREQ_PUBLIC_IP=$(curl -s ifconfig.me)
EOF

docker compose up -d
\`\`\`

First-run bootstrap auto-generates all secrets into a Docker volume. Subsequent runs reuse them.

## Required env vars (in .env)

| Variable | Description |
|---|---|
| `HAILFREQ_DOMAIN` | Identity domain users type to connect (e.g., `rpk.chat`) |
| `HAILFREQ_SERVER_HOSTNAME` | Server hostname (e.g., `server.rpk.chat`) — can equal `HAILFREQ_DOMAIN` for single-host |
| `HAILFREQ_ADMIN_EMAIL` | Used for Let's Encrypt registration |
| `HAILFREQ_PUBLIC_IP` | Your VPS public IPv4 — required for coturn ICE candidates |

## DNS

See [`docs/dns-setup.md`](docs/dns-setup.md) — two A records required for well-known delegation.

## Create the first admin user

\`\`\`bash
docker compose exec synapse register_new_matrix_user -c /data/homeserver.yaml -a http://localhost:8008
\`\`\`

(`podman compose exec` also works.)
```

Remove the older "Quick start" / "Two hostnames" sections.

- [ ] **Step 2: Commit**

```bash
cd /home/shreen/code/tactical-radio
git add server/README.md
git commit -m "kit(docs): server README for single-file deployment"
```

---

### Task 12: Publish compose.yml as a release asset

**Files:** none (release process)

The compose.yml should be downloadable via a stable URL. GitHub provides `https://github.com/HailingFrequency/hailfreq/releases/latest/download/<asset>` which redirects to the current latest release's asset.

- [ ] **Step 1: Update the existing release workflow (or create one)**

Check if `.github/workflows/release.yml` exists. If not, create:

```yaml
name: Attach kit assets to release

on:
  release:
    types: [created]

jobs:
  attach-compose:
    runs-on: ubuntu-latest
    permissions:
      contents: write
    steps:
      - uses: actions/checkout@v4
      - name: Upload compose.yml to release
        run: gh release upload "${{ github.event.release.tag_name }}" server/compose.yml --clobber
        env:
          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
```

This fires whenever a release is created (manually via `gh release create` or via the UI) and attaches the current `server/compose.yml` to it.

- [ ] **Step 2: Commit**

```bash
cd /home/shreen/code/tactical-radio
git add .github/workflows/
git commit -m "kit(ci): attach compose.yml to GitHub releases for one-line install"
```

---

### Task 13: Remove the old multi-file kit and setup.sh

**Files:**
- Delete: `server/Caddyfile.template`
- Delete: `server/livekit/livekit.yaml.template`
- Delete: `server/coturn/turnserver.conf.template`
- Delete: `server/synapse/homeserver.yaml.template`
- Delete: `server/synapse/log.config`
- Delete: `server/synapse/init-db.sh`
- Delete: `server/scripts/setup.sh`
- Delete: `server/scripts/generate-secrets.sh`
- Delete: `server/.env.example`

The new model is self-contained in compose.yml. The templates and setup script become obsolete.

- [ ] **Step 1: Verify nothing in the repo still references the deleted files**

```bash
cd /home/shreen/code/tactical-radio
grep -rn "Caddyfile.template\|setup.sh\|generate-secrets.sh\|homeserver.yaml.template\|livekit.yaml.template\|turnserver.conf.template" . --exclude-dir=node_modules --exclude-dir=.git 2>/dev/null | head -10
```

Update any remaining references in docs.

- [ ] **Step 2: Delete the files**

```bash
cd /home/shreen/code/tactical-radio
rm -f server/Caddyfile.template
rm -f server/livekit/livekit.yaml.template
rm -f server/coturn/turnserver.conf.template
rm -f server/synapse/homeserver.yaml.template
rm -f server/synapse/log.config
rm -f server/synapse/init-db.sh
rm -f server/scripts/setup.sh
rm -f server/scripts/generate-secrets.sh
rm -f server/.env.example
# Remove now-empty directories
rmdir server/livekit server/coturn server/synapse 2>/dev/null || true
```

- [ ] **Step 3: Update the kit's CHANGELOG / Makefile / docs references**

Likely files needing updates: `server/Makefile`, `server/docs/deployment.md`, `server/docs/update.md`.

The Makefile probably has `setup:` and `clean:` targets referencing setup.sh and the template files. Adjust to use compose directly.

- [ ] **Step 4: Commit**

```bash
cd /home/shreen/code/tactical-radio
git add -A server/
git commit -m "kit: remove multi-file template kit (replaced by inline configs in compose.yml)"
```

---

### Task 14: Smoke test the single-file stack in a clean Podman environment

**Files:** none (verification)

We need a clean environment that doesn't have the v0.2 stack running on it. Options:
- Use rootless podman on the dev machine (separate from the rpk.chat VPS deployment)
- Spin up a temporary VPS
- Use podman-in-podman (complex)

Easiest: the dev machine likely has podman/docker. Use a separate compose project name (the `name:` field at the top of compose.yml or `-p` flag).

- [ ] **Step 1: Create a temporary test directory + .env**

```bash
mkdir -p /tmp/hailfreq-v03-test && cd /tmp/hailfreq-v03-test
cp /home/shreen/code/tactical-radio/server/compose.yml ./compose.yml

cat > .env <<EOF
HAILFREQ_DOMAIN=test.local
HAILFREQ_SERVER_HOSTNAME=server.test.local
HAILFREQ_ADMIN_EMAIL=test@test.local
HAILFREQ_PUBLIC_IP=127.0.0.1
EOF
```

- [ ] **Step 2: Bring up the stack with a unique project name**

```bash
cd /tmp/hailfreq-v03-test
docker compose -p hf-v03-test up -d 2>&1 | tail -10 || \
podman compose -p hf-v03-test up -d 2>&1 | tail -10
```

- [ ] **Step 3: Wait for healthy, check bootstrap ran**

```bash
sleep 30
docker compose -p hf-v03-test ps 2>&1 | head -10 || podman compose -p hf-v03-test ps 2>&1 | head -10
docker compose -p hf-v03-test logs bootstrap 2>&1 | head -10 || podman compose -p hf-v03-test logs bootstrap 2>&1 | head -10
```

Expected: bootstrap logged "Generated 7 secrets". Postgres + Synapse went healthy.

- [ ] **Step 4: Verify Synapse internal endpoint responds**

```bash
docker compose -p hf-v03-test exec synapse curl -sS http://localhost:8008/health || \
podman compose -p hf-v03-test exec synapse curl -sS http://localhost:8008/health
```

Expected: `OK`.

- [ ] **Step 5: Verify livekit-auth healthy**

```bash
docker compose -p hf-v03-test exec livekit-auth wget -qO- http://localhost:8088/health || \
podman compose -p hf-v03-test exec livekit-auth wget -qO- http://localhost:8088/health
```

Expected: `{"ok":true}`.

- [ ] **Step 6: Tear down the test stack**

```bash
docker compose -p hf-v03-test down -v 2>&1 | tail -5 || podman compose -p hf-v03-test down -v 2>&1 | tail -5
rm -rf /tmp/hailfreq-v03-test
```

No commit (verification only).

---

## Phase F — Release (historical)

The plan called for a server-only release with its own changelog entry, Git tag and Compose attachment. The desktop followed a separate release schedule. See the [dated release entry](../../../CHANGELOG.md#server-kit-single-file-deployment---2026-05-29). The original tagging and upload commands have been retired.

## Done

The original plan defined success as follows:

- Single compose.yml downloadable from a stable URL
- Operator's deploy: 4-line .env + `docker compose up -d` — no other files needed
- Secrets auto-generated; no manual `gen-secrets.sh`
- livekit-auth pullable from both Docker Hub and GHCR; Docker Hub is the default
- Existing rpk.chat v0.2 deployment continues running unaffected
- Single-file server kit released and tested in a fresh environment

**Known gotchas for the next implementation pass:**

- CitizenID OIDC is currently left as empty in the inline homeserver.yaml. Operators wanting OIDC need to edit the template via the compose.yml override mechanism (or wait for a v0.4 that re-introduces conditional OIDC inline).
- The bootstrap container only generates secrets once. If an operator wants to rotate, they delete the `hailfreq-secrets` volume + `synapse_data` volume (since the macaroon secret derives session keys).
- macOS untested per project scope.

**Next steps:**

- Real-world: invite a guild member to try the new install path; verify the "one curl" model holds up
- Consider follow-up: a tiny `gen-env.sh` that produces the .env file from interactive prompts for non-CLI operators
