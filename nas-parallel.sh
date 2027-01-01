#!/usr/bin/env bash
# Run from the official Workspace checkout. This manages ONE optional web UI.
set -euo pipefail
name=freeframe-workspace-trial
label=freeframe.parallel-workspace
branch=codex/preview-workspace
mode=${1:-check}
fail() { printf '%s\n' "$*" >&2; exit 1; }
case "$mode" in check|start|stop) ;; *) fail 'Use check, start or stop.';; esac
cd "$(git rev-parse --show-toplevel)"
export PATH="/usr/local/bin:$PATH"
command -v docker >/dev/null || fail 'Docker unavailable'
D=(docker)
if ! docker info >/dev/null 2>&1; then D=(sudo docker); fi
d() { "${D[@]}" "$@"; }
# A failed lookup must never be interpreted as a stopped production service.
owned() {
  local id
  id=$(d ps -aq --filter "name=^/$name$") || fail 'Cannot inspect the trial.'
  [[ -n "$id" ]] || return 1
  [[ "$(d inspect -f '{{index .Config.Labels "freeframe.parallel-workspace"}}' "$id")" == yes ]] || fail 'Unrelated trial name. Stopping.'
}
if [[ $mode == stop ]]; then
  if owned; then d stop "$name"; fi
  echo 'Parallel preview stopped. Use the main address.'
  exit 0
fi
revision=$(git rev-parse --verify "refs/remotes/origin/$branch^{commit}")
[[ "$revision" == "${2:-$revision}" ]] || fail 'Preview revision changed. Fetch again.'
echo "Preview candidate $revision"
prod=freeframe-web-1
proxy=freeframe-traefik-1
signature() {
  d inspect -f '{{.Id}} {{.State.Running}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' "$prod" freeframe-api-1 "$proxy" freeframe-workspace-private-1 freeframe-character-backup
}
before=$(signature)
[[ $(echo "$before" | grep -c ' true') == 5 && "$before" != *unhealthy* && "$before" != *starting* ]] || fail 'Check production health before building.'
net=$(d inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{println $k}}{{end}}' "$proxy")
[[ -n "$net" && "$net" != *$'\n'* ]] || fail 'Expected one proxy network.'
for container in "$prod" freeframe-workspace-private-1 freeframe-api-1; do
  d inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{println $k}}{{end}}' "$container" | grep -Fx "$net" >/dev/null || fail "Missing $container on $net"
done
for router in studio-compat studio-compat-secure; do
  [[ $(d inspect -f "{{index .Config.Labels \"traefik.http.routers.$router.rule\"}}" "$prod") == 'Path(`/workspace-preview/api/character-scan`)' ]] || fail 'Production Studio routing is missing.'
done
d exec "$prod" node -e 'Promise.all(["http://workspace-private:8000/health","http://api:8000/health"].map(async u=>{const r=await fetch(u,{signal:AbortSignal.timeout(6000)});if(!r.ok)process.exit(1)}))'
legacy=$(d ps -q --filter 'name=^/freeframe-web-workspace-preview$')
[[ -z "$legacy" ]] || fail 'Legacy preview running. No changes made.'
echo "Official Workspace and routing verified on $net"
if [[ $mode == check ]]; then exit 0; fi
image="$name:$revision"
git archive "$revision:apps/web" | d build -f Dockerfile.prod \
  --build-arg NEXT_PUBLIC_API_URL=/api --build-arg NEXT_PUBLIC_BASE_PATH=/workspace-preview \
  --build-arg NEXT_PUBLIC_SECURE_PLAYBACK=1 --label "freeframe.workspace.revision=$revision" -t "$image" -
# sudo may expire during an image build.
if [[ ${D[0]} == sudo ]]; then sudo -v; fi
common=(--network "$net" --cap-drop ALL --security-opt no-new-privileges:true
  -e NEXT_PUBLIC_BASE_PATH=/workspace-preview -e NEXT_PUBLIC_SECURE_PLAYBACK=1
  -e API_INTERNAL_URL=http://api:8000 -e FF_PARALLEL_WORKSPACE=1 -e FF_WORKSPACE_SPEAKERS=1)
verify() {
  d exec "$1" node -e '
    const root="http://127.0.0.1:3000/workspace-preview";
    (async()=>{
      for(let i=0;i<45;i++){
        const r=await fetch(root+"/login",{signal:AbortSignal.timeout(3000)}).catch(()=>null)
        if(r?.ok && r.url.startsWith(root+"/") && (await r.text()).includes("/workspace-preview/_next/"))break
        if(i===44)throw Error("Preview login unavailable")
        await new Promise(done=>setTimeout(done,1000))
      }
      for(const url of ["http://workspace-private:8000/health","http://api:8000/health"]){
        if(!(await fetch(url,{signal:AbortSignal.timeout(5000)})).ok)throw Error("Service unavailable")
      }
      for(const endpoint of ["workspace-playback","workspace-characters","workspace-music","workspace-transcription"]){
        const res=await fetch(root+"/api/"+endpoint,{method:"POST",redirect:"manual",signal:AbortSignal.timeout(5000)})
        console.log(endpoint,res.status)
        if(res.status!==401)throw Error("Unexpected preview API response")
      }
    })().catch(e=>{console.error(e.message);process.exit(1)})'
}
stage=$(d run -d --rm "${common[@]}" --label traefik.enable=false "$image")
old=''
new=''
cleanup() {
  rc=$?
  trap - EXIT
  if [[ -n "$stage" ]]; then d stop "$stage" >/dev/null || true; fi
  if ((rc!=0)); then
    if [[ -n "$new" ]]; then d rm -f "$new" >/dev/null || true; fi
    if [[ -n "$old" ]]; then
      d rename "$old" "$name" && { if [[ $was == true ]]; then d start "$name"; fi; } || true
    fi
    echo 'Preview did not pass. Production was not replaced.' >&2
  fi
  exit "$rc"
}
trap cleanup EXIT
verify "$stage"
d stop "$stage" >/dev/null
stage=''
[[ "$(signature)" == "$before" ]] || fail 'Production changed during the build. Retry when idle.'
if owned; then
  was=$(d inspect -f '{{.State.Running}}' "$name")
  previous="$name-old-$$"
  d rename "$name" "$previous"
  old=$previous
  if [[ "$was" == true ]]; then d stop "$old"; fi
fi
rule='(Path(`/workspace-preview`) || PathPrefix(`/workspace-preview/`)) && !Path(`/workspace-preview/api/character-scan`)'
new=$(d run -d --name "$name" "${common[@]}" --label "$label=yes" \
  --label traefik.enable=true --label "traefik.docker.network=$net" \
  --label "traefik.http.routers.fftrial.rule=$rule" --label traefik.http.routers.fftrial.entrypoints=web \
  --label traefik.http.routers.fftrial.priority=100 --label traefik.http.routers.fftrial.service=fftrial \
  --label "traefik.http.routers.fftrialtls.rule=$rule" --label traefik.http.routers.fftrialtls.entrypoints=websecure \
  --label traefik.http.routers.fftrialtls.tls=true --label traefik.http.routers.fftrialtls.priority=100 \
  --label traefik.http.routers.fftrialtls.service=fftrial --label traefik.http.services.fftrial.loadbalancer.server.port=3000 "$image")
verify "$new"
[[ "$(signature)" == "$before" ]] || fail 'Production changed during startup.'
trap - EXIT
if [[ -n "$old" ]]; then d rm "$old" >/dev/null || echo "Stopped trial retained $old"; fi
echo "Preview ready $revision at /workspace-preview/ · shared data, real edits. Production unchanged."
