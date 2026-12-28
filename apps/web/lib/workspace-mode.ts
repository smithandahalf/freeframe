// During the rollout both entry points share one private service and one
// Studio queue. Studio requires a direct POST at its existing address.
const prefix = '/workspace-preview'

export function workspaceEnabled() {
  const base = process.env.NEXT_PUBLIC_BASE_PATH || ''
  return base === prefix || (base === '' && process.env.NEXT_PUBLIC_WORKSPACE === '1')
}

type Service = '/character-scan' | '/workspace-characters' | '/workspace-speakers'
  | '/workspace-transcription' | '/workspace-music'

export function workspaceService(path: Service) {
  // A disabled build must never connect to the preview on the same host.
  const base = workspaceEnabled() ? prefix : process.env.NEXT_PUBLIC_BASE_PATH || ''
  return base + '/api' + path
}
