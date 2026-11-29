# Test CareerOS locally

Use the [workspace checkout](https://github.com/FievezRomain/careeros-workspace)
with its submodules. Infrastructure provides the launcher and reads each API,
the Web app and the Acceptance project from that checkout. Use Node.js 22.12+,
Python 3.14, uv 0.13.9 and Docker Engine with Compose. The launcher calls
uv as a Python module, so install it with `python -m pip install uv==0.13.9`.
The services and bootstrap use the locked Python 3.14 environments.

```sh
git submodule update --init --recursive
node infrastructure/scripts/local-v1.mjs install
node infrastructure/scripts/local-v1.mjs start
```

Open [CareerOS](http://localhost:3000). Sign in with the synthetic user stored
in the ignored `infrastructure/.local/keycloak-test-user.json`. The launcher
starts the service-owned PostgreSQL databases, RabbitMQ, SeaweedFS, Keycloak
and Mailpit using Compose, then runs all ten API factories and the Web app on
loopback. Local Keycloak supplies a tenant claim and the grants required by
the browser client. The test account and all records should remain synthetic.

Use Ctrl+C to stop the Web and API processes. To stop Docker services while
preserving their local volumes, run these from the workspace root.

```sh
docker compose --env-file infrastructure/infra/dependencies/.env -f infrastructure/infra/dependencies/compose.local.yml stop
docker compose --env-file infrastructure/infra/keycloak/.env -f infrastructure/infra/keycloak/compose.local.yml stop
```

The browser supports manual profile and search-criteria checks against the live
local APIs. A fresh installation starts with an empty catalog and funnel.

## Automated local scenarios

```sh
node infrastructure/scripts/local-v1.mjs verify
```

Run `verify` with the foreground launcher stopped. It runs the local smoke,
the V1 journey and both n8n scenarios. For the startup and sign-in check alone,
run `node infrastructure/scripts/local-v1.mjs smoke`. The smoke exercises the real
Keycloak PKCE exchange and the Web-to-API proxy. The V1 journey runs in
separate fixtures, with synthetic search, matching and Telegram data.
The workflow tests launch n8n and simulated endpoints in disposable Docker
environments. The fixtures supply event handoffs for isolated discovery and delivery checks. OpenAI, web search and Telegram
are external integrations. Local development uses no provider credentials.
