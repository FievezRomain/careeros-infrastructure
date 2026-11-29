"""Back up or recover the named volumes of the single-node CareerOS stacks."""

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from uuid import uuid4

PROJECT_LABEL = "com.docker.compose.project"
VOLUME_LABEL = "com.docker.compose.volume"
RESTORE_LABEL = "org.careeros.recovery.run"
DEPENDENCIES = ("postgres_data", "rabbitmq_data", "object_storage_data")
IDENTITY = ("keycloak_database",)
TAR_IMAGE = "postgres:16.15"
REPOSITORY = Path(__file__).resolve().parents[1]
FORMAT_VERSION = 1


class RecoveryError(Exception):
    pass


def docker(*args, stdin=None, stdout=subprocess.PIPE):
    result = subprocess.run(
        ["docker", *args], stdin=stdin, stdout=stdout, stderr=subprocess.DEVNULL, check=False,
    )
    if result.returncode:
        raise RecoveryError(f"Docker {args[0]} failed (exit {result.returncode}).")
    return (result.stdout or b"").decode("utf-8").strip()


def volume_map(dependencies, keycloak):
    return {logical: project for project, names in (
        (dependencies, DEPENDENCIES), (keycloak, IDENTITY),
    ) for logical in names}


def labels(name):
    return json.loads(docker("volume", "inspect", "--format", "{{json .Labels}}", name)) or {}


def require_idle(name):
    if docker("ps", "--filter", f"volume={name}", "--format", "{{.ID}}"):
        raise RecoveryError(f"Stop all containers using {name} before continuing.")


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def tar(name, archive, extract=False):
    require_idle(name)
    mount = f"type=volume,source={name},target=/data,volume-nocopy"
    command = ["run", "--rm", "--network", "none", "--read-only",
               "--security-opt", "no-new-privileges", "--entrypoint", "tar"]
    if extract:
        with archive.open("rb") as stream:
            docker(*command, "-i", "--mount", mount, TAR_IMAGE, "--numeric-owner",
                   "--same-owner", "--same-permissions", "-C", "/data", "-xzf", "-", stdin=stream)
    else:
        with archive.open("xb") as stream:
            docker(*command, "--mount", mount + ",readonly", TAR_IMAGE, "--numeric-owner",
                   "-C", "/data", "-czf", "-", ".", stdout=stream)


def backup(folder, projects):
    if folder.is_relative_to(REPOSITORY):
        raise RecoveryError("Choose a private backup location outside the Infrastructure checkout.")
    for logical, project in projects.items():
        name = f"{project}_{logical}"
        current = labels(name)
        if current.get(PROJECT_LABEL) != project or current.get(VOLUME_LABEL) != logical:
            raise RecoveryError(f"{name} is not the expected Compose volume.")
        require_idle(name)

    folder.mkdir(mode=0o700)
    archives = {}
    for logical, project in projects.items():
        archive = folder / f"{logical}.tar.gz"
        tar(f"{project}_{logical}", archive)
        archives[archive.name] = digest(archive)
    for logical, project in projects.items():
        require_idle(f"{project}_{logical}")

    pending = folder / "manifest.tmp"
    pending.write_text(json.dumps({"version": FORMAT_VERSION, "sha256": archives}, indent=2) + "\n",
                       encoding="utf-8")
    pending.replace(folder / "manifest.json")


def check_archives(folder, projects):
    payload = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
    expected = {f"{logical}.tar.gz" for logical in projects}
    if not isinstance(payload, dict) or payload.get("version") != FORMAT_VERSION:
        raise RecoveryError("Unsupported recovery manifest.")
    hashes = payload.get("sha256")
    if not isinstance(hashes, dict) or set(hashes) != expected:
        raise RecoveryError("The recovery manifest does not contain the expected volume set.")
    for basename in sorted(expected):
        archive = folder / basename
        if archive.is_symlink() or not archive.is_file() or digest(archive) != hashes[basename]:
            raise RecoveryError(f"Failed integrity check for {basename}.")


def restore(folder, projects):
    check_archives(folder, projects)
    existing = set(docker("volume", "ls", "--format", "{{.Name}}").splitlines())
    for logical, project in projects.items():
        if f"{project}_{logical}" in existing:
            raise RecoveryError(f"Restore target volume already exists for {project}.")
    for project in set(projects.values()):
        if docker("ps", "-a", "--filter", f"label={PROJECT_LABEL}={project}", "--format", "{{.ID}}"):
            raise RecoveryError(f"Restore target project {project} already has containers.")

    created = []
    run_id = uuid4().hex
    try:
        for logical, project in projects.items():
            name = f"{project}_{logical}"
            docker("volume", "create", "--label", f"{PROJECT_LABEL}={project}",
                   "--label", f"{VOLUME_LABEL}={logical}", "--label", f"{RESTORE_LABEL}={run_id}", name)
            if labels(name).get(RESTORE_LABEL) != run_id:
                raise RecoveryError(f"Restore target volume {name} was created by another operation.")
            created.append(name)
            tar(name, folder / f"{logical}.tar.gz", extract=True)
    except (RecoveryError, OSError, ValueError, KeyboardInterrupt):
        for name in reversed(created):
            try:
                if labels(name).get(RESTORE_LABEL) == run_id:
                    docker("volume", "rm", name)
            except (RecoveryError, OSError, ValueError):
                print(f"Recovery cleanup needs attention for {name}.", file=sys.stderr)
        raise


def project_name(value):
    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]*", value):
        raise argparse.ArgumentTypeError("Expected a Docker Compose project name.")
    return value


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("backup", "restore"))
    parser.add_argument("directory", type=Path)
    parser.add_argument("--dependencies-project", type=project_name, required=True)
    parser.add_argument("--keycloak-project", type=project_name, required=True)
    args = parser.parse_args()
    if args.dependencies_project == args.keycloak_project:
        parser.error("Dependencies and Keycloak need distinct Compose projects.")
    projects = volume_map(args.dependencies_project, args.keycloak_project)
    os.umask(0o077)
    try:
        operation = backup if args.mode == "backup" else restore
        operation(args.directory.resolve(), projects)
    except RecoveryError as error:
        parser.exit(1, f"Recovery failed. {error}\n")
    except (OSError, ValueError, KeyboardInterrupt):
        parser.exit(1, "Recovery failed. Check Docker access, the backup directory and the manifest.\n")
    print(f"Recovery {args.mode} completed for {len(projects)} volumes.")


if __name__ == "__main__":
    main()
