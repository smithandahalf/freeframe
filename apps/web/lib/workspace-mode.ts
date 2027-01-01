const prefix = '/workspace-preview'

export function workspaceEnabled() {
  const base = process.env.NEXT_PUBLIC_BASE_PATH || ''
  return base === prefix || (base === '' && process.env.NEXT_PUBLIC_WORKSPACE === '1')
}

type Service = '/character-scan' | '/workspace-characters' | '/workspace-speakers'
  | '/workspace-playback' | '/workspace-transcription' | '/workspace-music'

export function workspaceService(path: Service) {
  return (process.env.NEXT_PUBLIC_BASE_PATH || '') + '/api' + path
}

// Never derive the private destination from client headers.
export function workspaceBackend() {
  return process.env.NEXT_PUBLIC_BASE_PATH === prefix && process.env.FF_PARALLEL_WORKSPACE !== '1'
    ? 'http://freeframe-workspace-speakers:8000'
    : 'http://workspace-private:8000'
}
