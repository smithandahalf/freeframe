#!/usr/bin/env bash
# Exercise the read-only NAS preflight without Docker or a production checkout.
set -euo pipefail
script="$(cd "$(dirname "$0")/../.." && pwd)/nas-workspace.sh"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
touch "$tmp/.env.prod"
git() {
  case "$*" in
    'archive synthetic:apps/web') echo fixture ;;
    'rev-parse --show-toplevel') echo "$tmp" ;;
    'rev-parse --verify refs/remotes/origin/codex/preview-workspace^{commit}') echo synthetic ;;
    *) return 1 ;;
  esac
}
docker() {
  case "$1 ${2:-}" in
    'info ') return 0 ;;
    'build -f') cat >/dev/null ;;
    'run --rm')
      [[ "$*" == *'--entrypoint node '* ]] || exit 1
      case "$scenario" in
        expired) return 1 ;;
        missing-route) echo missing ;;
        present) echo present ;;
      esac ;;
    'ps --filter') [[ "$3" == label=com.docker.compose.service=traefik ]] && echo router ;;
    'network inspect') printf '001\n002\n003\n004\n' ;;
    'inspect -f')
      case "$3" in
        *'{{.Id}}'*)
          echo '001|/other|other|api|False|running|other-image|net=api '
          echo '002|/task|main|api|True|running|task-image|net=api '
          echo '003|/web|main|web|False|running|web-image|net=web '
          if [[ "$scenario" != missing && "$scenario" != alias ]]; then
            echo '004|/live|main|api|False|running|current|net=api '
          fi
          case "$scenario" in
            alias|clash) echo '005|/alternate|main|backend|False|running|current|net=api ' ;;
            mixed) echo '006|/new|main|api|False|running|different|net=api ' ;;
            replicas) echo '007|/replica|main|api|False|running|current|net=api ' ;;
          esac ;;
        *project*) echo main ;;
        *NetworkSettings*) echo net ;;
        *) return 1 ;;
      esac ;;
    *) return 1 ;;
  esac
}
check() (
  set -- check
  # shellcheck source=/dev/null
  source "$script"
)
for scenario in normal alias replicas; do
  check >"$tmp/result"
  grep -Eq 'Using API (live|alternate|replica) on net' "$tmp/result"
done
for scenario in missing clash mixed; do
  if check >"$tmp/result" 2>&1; then exit 1; fi
  grep -Eq 'No running API|claim the API|Different API images' "$tmp/result"
done

# Stop before the library check. A Docker failure cannot prove a missing route.
for scenario in expired missing-route present; do
  # shellcheck source=/dev/null
  if (set --; source "$script") >"$tmp/result" 2>&1; then exit 1; fi
  case "$scenario" in
    expired) grep -q 'Check sudo and Docker access' "$tmp/result" ;;
    missing-route) grep -q 'lacks the transcription route' "$tmp/result" ;;
    present) grep -q 'Checking the persistent project character library' "$tmp/result" ;;
  esac
done
