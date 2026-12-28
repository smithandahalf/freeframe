#!/usr/bin/env bash
# Snapshot only the shared character library. Never replace live data.
set -euo pipefail
umask 077
if [[ $# != 1 || "$1" != /* || ! -d "$1" ]]; then
  echo "Supply an existing private backup directory by absolute path." >&2
  exit 2
fi
service=freeframe-workspace-speakers
docker_cmd=(docker)
if ! docker info >/dev/null 2>&1; then docker_cmd=(sudo docker); fi
if [[ $("${docker_cmd[@]}" inspect -f '{{index .Config.Labels "freeframe.workspace-preview"}}' "$service") != yes ]]; then
  echo "Workspace service unavailable. No backup created." >&2
  exit 1
fi
script=$(cat "$(dirname "$0")/tools/workspace_snapshot.py")
folder=$(mktemp -d "$1/workspace-XXXXXXXX")
file="$folder/characters.sqlite"
# Keep incomplete snapshots visibly separate, even if verification is interrupted.
"${docker_cmd[@]}" exec -i "$service" python -c "$script" backup </dev/null >"$file.partial"
counts=$("${docker_cmd[@]}" exec -i "$service" python -c "$script" verify <"$file.partial")
[[ -s "$file.partial" && -n "$counts" ]] || exit 1
mv "$file.partial" "$file"
printf 'Verified character library %s\n%s\n' "$file" "$counts"
