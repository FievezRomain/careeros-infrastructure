# V1 backup and restore

This runbook applies to the single-node [Dependencies](dependencies.md) and
[Keycloak](keycloak.md) Compose stacks. One cold recovery set contains the
PostgreSQL volume with all service-owned databases and roles, the separate
Keycloak database, SeaweedFS data and RabbitMQ state. Resume metadata and S3
object bytes must come from the same set. Keep the same storage image versions
and RabbitMQ node name through recovery. Record the Infrastructure revision,
image digests, timestamp and approved retention with the set.

## Back up

1. Schedule a maintenance window. Disable incoming writes and stop service
   writers, scheduled workflows and consumers. Wait for in-flight work to
   settle. Stop Keycloak and the dependency services gracefully.
2. Run the backup with the source Compose project names. Use a private new
   directory outside Git checkouts, on encrypted storage.

```sh
docker compose --env-file infra/keycloak/.env -f infra/keycloak/compose.local.yml stop --timeout 60
docker compose --env-file infra/dependencies/.env -f infra/dependencies/compose.local.yml stop --timeout 60

install -d -m 700 "$HOME/private-recovery"
python scripts/backup_restore.py backup "$HOME/private-recovery/careeros-v1" \
  --dependencies-project careeros-dependencies-local \
  --keycloak-project careeros-auth-local
```

Docker access and Python 3.14 are required. Use the same Compose project
names in the stop commands if your deployment overrides the defaults.
The tool checks the expected volume labels and refuses live mounts. It
publishes the SHA-256 manifest after all four archives finish. Treat a set as
complete only when it has a manifest and passes an integrity check. Store the
complete set with restricted access and the environment secrets separately.
Keep an encrypted off-host copy according to your retention policy. Archives
contain private service state, including credential material.

## Restore and verify

1. Choose fresh Compose project names on an isolated recovery host or network.
   Make the compatible images and the corresponding environment secrets
   available. Restore from the trusted copy of the recovery set.

```sh
python scripts/backup_restore.py restore "$HOME/private-recovery/careeros-v1" \
  --dependencies-project careeros-recovered-deps \
  --keycloak-project careeros-recovered-auth
```

2. Start both Compose stacks with the new names using `-p` and `up -d --wait` with their original
   compatible configuration. Keep the recovery environment separate from live
   routes and from the source stack's fixed ports and networks. The tool checks
   every digest before allocating volumes and refuses existing target volumes
   or containers. If interrupted, inspect the named target resources and use
   fresh names for a retry.
3. Verify dependency health, owner-scoped database reads, artifact checksums
   against Resume metadata, the expected realm and broker queues. Check service
   readiness before reconnecting traffic. Review restored account deletions
   and outstanding delivery work before re-enabling consumers or outbound actions.
4. Record the time of the completed backup, time to verified recovery, checks
   performed and cutover decision. The recovery point is the last complete set.

Managed databases, external identity providers and clustered storage need
their own coordinated recovery procedures and verification on the target environment.

## Rehearse with synthetic data

With Docker Compose 2.24.4 or newer, Python 3.14, Bash, AWS CLI v2, curl and jq,
run `bash tests/backup-restore-smoke.sh`. It launches disposable source and
target stacks and verifies restored data, cross-service database denial,
artifact integrity, Keycloak signing keys and a persistent RabbitMQ event.
GitHub Actions runs the same rehearsal. [Compose override syntax](https://docs.docker.com/reference/compose-file/merge/#replace-value)
