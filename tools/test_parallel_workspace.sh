#!/bin/bash
# Run from repository root. Stub both external commands inside each test subshell.
set -eu
file=$(mktemp)
trap 'rm -f "$file"' EXIT
trial() ( source ./nas-parallel.sh "$@" )
git() {
 case "$1" in
 rev-parse) if [[ "$2" == --show-toplevel ]]; then pwd; else echo fixture; fi;;
 archive) echo stub;;
 *) exit 1;;
 esac
}
docker() {
 echo "$1 ${2:-} ${3:-}" >> "$file"
 case "$1" in
  ps) if [[ $2 == -aq ]]; then echo oldtrial; fi;;
  inspect)
   case "$3" in
    *'.State.Health'*) exit 35;;
    *'with index .State "Health"'*)
      printf 'web %s %s\n' "${running:-true}" "${health:-healthy}"
      printf '%s true healthy\n' api private
      printf '%s true no-healthcheck\n' proxy backup;;
    *NetworkSettings*) echo shared;;
    *studio-compat*) echo 'Path(`/workspace-preview/api/character-scan`)';;
    *parallel-workspace*) echo yes;;
    *State.Running*) echo true;;
    *) exit 1;;
   esac;;
  exec) if [[ "$2" == new && "$failnew" == yes ]];then return 1;fi;;
  build) cat >/dev/null;;
  run)
    case " $* " in
      *" -v "*|*" --volume "*|*" --mount "*|*" -p "*|*" --publish "*|*FF_STUDIO_SPOOL*) exit 32;;
    esac
    [[ "$*" == *"FF_PARALLEL_WORKSPACE=1"* ]] || exit 33
    if [[ "$3" == --rm ]];then echo stage
    else
      [[ "$*" == *'!Path(`/workspace-preview/api/character-scan`)'* ]] || exit 34
      echo new
    fi;;
  info|rename|start|stop|rm) ;;
  *) exit 1;;
 esac
}
failnew=no
: >"$file"
trial check
for state in unhealthy starting unknown stopped; do
  health=$state
  running=true
  if [[ $state == stopped ]]; then running=false; health=no-healthcheck; fi
  set +e
  trial start fixture
  rc=$?
  set -e
  [[ $rc == 1 ]]
done
unset running health
if grep -q '^build ' "$file"; then exit 1; fi
trial start fixture
trial stop
export failnew=yes
set +e
trial start fixture
rc=$?
set -e
[[ $rc == 1 ]]
grep '^start freeframe-workspace-trial ' "$file"
if grep -E '^(stop|rm|rename|start) .*freeframe-(api|web|traefik|character|workspace-private)' "$file";then exit 1;fi
echo mock-passed
