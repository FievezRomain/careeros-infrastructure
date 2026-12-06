# Run CareerOS locally with Docker Compose

Use the Workspace checkout with its submodules and Docker Compose 2.24 or
newer. From the `infrastructure` directory, fill `infra/dependencies/.env`
and `infra/keycloak/.env` from their adjacent examples. Use URL-safe local
passwords for the PostgreSQL roles because Compose interpolates them into the
database URLs. The existing `python scripts/bootstrap_local.py` can generate
both files with Python 3.14.

```sh
docker compose --env-file infra/dependencies/.env -f infra/dependencies/compose.local.yml up -d --wait
docker compose --env-file infra/keycloak/.env -f infra/keycloak/compose.local.yml up -d --wait
node scripts/provision-local-keycloak.mjs --v1
docker compose --env-file infra/dependencies/.env -f infra/application/compose.local.yml up -d --build --wait
```

Run the provisioning command on the first start, once Keycloak answers on
port 8081. It requires Node.js and writes the local account credentials to the
ignored `.local/keycloak-test-user.json`.

Open [CareerOS](http://localhost:3000), [n8n](http://localhost:5678) or
[Mailpit](http://localhost:8025). The Web and the ten APIs are built from the
Workspace sources. The apps share the Web container's loopback network so
the API settings' HTTPS policy still applies outside this local stack.
The Web proxies HTTP APIs, Keycloak signing keys and S3 requests to their
real services. Named volumes preserve app data when you stop the containers.

The application Compose file supplies the complete Nginx and Uvicorn startup
commands in both build and image modes. It also clears the entrypoint of older
API images so the same command works with either image generation. Set
`CAREEROS_API_BIND_HOST` in the Compose environment to change the API bind
address. The shared local network defaults to `127.0.0.1`.

## Run published images

Each Web or API repository calculates its next semantic version from merged
pull-request labels and titles through Release Drafter, publishes the GitHub
release, then publishes its image in `ghcr.io/fievezromain` with that version
(for example `0.1.0`). Copy
`infra/application/images.env.example` to the ignored
`infra/application/.env.images` file and set every service version to the tag
selected for that component. Keep `CAREEROS_REGISTRY` unchanged unless the
images are mirrored elsewhere.

Set `CAREEROS_OIDC_ISSUER` and `CAREEROS_WEB_OIDC_CLIENT_ID` in the same file.
Use the issuer URL reachable by the browser and recognized by the APIs.
Set `CAREEROS_OIDC_JWKS_URL` when the APIs need a different route to the signing
keys. The Web callback, post-logout redirect and Profile API default to the
browser's origin. The sample file lists their optional overrides.
Register the selected redirect and logout URLs with the OIDC provider.

Set the `CAREEROS_NGINX_*_UPSTREAM` values and `CAREEROS_NGINX_KEYCLOAK_HOST_HEADER`
in the same file. Compose supplies these values when it starts Nginx. Use
origins reachable from Web.
For a separate Docker network, a value such as `http://profile:8111` requires
Web and Profile to share that network and Profile to listen on its container
interface. Nginx resolves these service names at startup.

Sign in with `docker login ghcr.io` when the packages are private, then pull
and start the versioned images without a local application build:

```sh
docker compose --env-file infra/dependencies/.env --env-file infra/application/.env.images -f infra/application/compose.local.yml -f infra/application/compose.images.yml pull
docker compose --env-file infra/dependencies/.env --env-file infra/application/.env.images -f infra/application/compose.local.yml -f infra/application/compose.images.yml up -d --no-build --wait
```

The image override removes every CareerOS application `build` definition and
always pulls the selected tag. Dependencies, Keycloak and n8n keep their
separately pinned upstream images and existing startup commands.

## Integrations

Set actual provider credentials in the relevant ignored files under
`infra/application`. Use `.env.ai-gateway` for model and search providers,
`.env.job` for discovery configuration, `.env.matching` for AI extraction
and `.env.communication` for Telegram link signing. Use the corresponding
service's configuration docs. The internal AI gateway address is
`http://127.0.0.1:8119`.

To enable career-direction suggestions, copy `infra/application/profile.env.example`
to the ignored `infra/application/.env.profile`. Set `AI_GATEWAY_TOKEN` to an
AI gateway credential with the `ai:invoke` scope. Set `AI_GATEWAY_URL` to the
address reachable from Profile. Use HTTPS when Profile and the gateway run in
separate Docker network namespaces. The file is optional when suggestions are disabled.

Import the n8n workflows you want to run, supply their credentials in n8n
and put their runtime variables in `.env.n8n`. Keep workflow activation
explicit. [n8n runbooks](https://github.com/FievezRomain/careeros-automation/tree/main/docs)

Use the same Compose commands with `stop` to stop the stacks, starting
with the application stack. This local setup is scoped to loopback and uses
Keycloak development mode. See the [V1 release review](https://github.com/FievezRomain/careeros-workspace/blob/main/docs/quality/v1-security-review.md)
for deployment requirements.
