# Local platform dependencies

## Recommendation event topology

`infra/events/compose.yml` provisions the versioned topology in the existing
RabbitMQ virtual host on the shared Docker network. Profile has separate
subscriptions for n8n and Matching, and Job has a subscription for Matching.
Each quorum queue has its own durable dead-letter queue. Provisioning can be run
again safely with equivalent declarations. An incompatible declaration fails
without deleting any existing resources or messages.

Add the keys from `infra/events/events.env.example` to the deployment `.env`.
Use the management account for the one-shot topology service. Give each publisher
a separate RabbitMQ account with write access to its own exchange only. The
publisher database URLs point to the respective Profile and Job databases on the
Docker network. Percent-encode reserved characters in credentials embedded in URLs.

After the broker is healthy, provision the topology with:

```bash
docker compose --env-file /path/to/.env -f infra/events/compose.yml up --exit-code-from topology topology
```

Once Matching and n8n are ready to consume the queues, the owning services have
applied their migrations, and the `.env` selects releases containing the publisher
modules, start the publishers with:

```bash
docker compose --env-file /path/to/.env -f infra/events/compose.yml --profile recommendations up -d
```

During a migration from a previous topology, inspect existing declarations and
backlogs before cutting over. Stop a previous publisher only after successful
end-to-end delivery and replay have been verified with the new releases.

The V1 local dependency stack provides PostgreSQL 16, RabbitMQ 4 and an S3-compatible SeaweedFS endpoint. It is single-node development infrastructure, not a production availability model.

## Configure

Prerequisites: Docker Engine with the Compose plugin and Python 3.14.

```bash
python scripts/bootstrap_local.py
python scripts/validate_local_env.py
```

Bootstrap creates ignored, private environment files for dependencies and Keycloak with independent local-only values. Re-running it never overwrites an existing file. Validation checks required variables, secret independence, private POSIX permissions, Docker Compose availability and all local Compose configurations without printing values.

To supply values manually, copy `.env.example` to `.env`, fill every value and run the validator. Empty, short or reused secrets fail before any container starts. Never reuse these credentials outside local development.

## Start and verify

```bash
docker compose \
  --env-file infra/dependencies/.env \
  -f infra/dependencies/compose.local.yml \
  up -d --wait

docker compose \
  --env-file infra/dependencies/.env \
  -f infra/dependencies/compose.local.yml \
  ps
```

Published endpoints are restricted to loopback:

| Dependency | Local endpoint | Container endpoint |
| --- | --- | --- |
| PostgreSQL | `localhost:5432` | `postgres:5432` |
| RabbitMQ AMQP | `localhost:5672` | `rabbitmq:5672` |
| RabbitMQ management | `http://localhost:15672` | `http://rabbitmq:15672` |
| S3 API | `http://localhost:8333` | `http://object-storage:8333` |

PostgreSQL initializes one logical database, owner role and password per backend service. Public database access is revoked; no service may use the admin account or another service's role. The fixed database names are `careeros_identity`, `careeros_profile`, `careeros_job`, `careeros_matching`, `careeros_resume`, `careeros_ats`, `careeros_application`, `careeros_communication`, `careeros_analytics` and `careeros_ai_gateway`.

RabbitMQ creates the local `careeros` vhost. Exchanges, queues, policies and service-specific permissions are introduced with their owning event contracts. SeaweedFS creates the `careeros-resumes` bucket and requires S3 credentials.

## Stop

```bash
docker compose \
  --env-file infra/dependencies/.env \
  -f infra/dependencies/compose.local.yml \
  down
```

Named volumes preserve local state. Do not add `--volumes` unless intentionally discarding all synthetic local dependency data.

## Limits

- The stack has no high availability, public ingress or production TLS configuration.
- Local management and data ports must remain loopback-bound.
- Production credentials come from environment-specific secret stores.
- Use the [V1 backup and restore runbook](backup-restore.md) to recover the local data volumes.
