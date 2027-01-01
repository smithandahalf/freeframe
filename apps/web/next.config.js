/**
 * Mount the app under a sub-path (e.g. /freeframe) instead of the domain root.
 * Build-time: set NEXT_PUBLIC_BASE_PATH and rebuild the web image. Empty by
 * default, so root deployments are unchanged.
 */
const basePath = process.env.NEXT_PUBLIC_BASE_PATH || ''

if (!basePath && process.env.NEXT_PUBLIC_WORKSPACE === '1' && process.env.NEXT_PUBLIC_SECURE_PLAYBACK !== '1') {
  throw new Error('Root Workspace requires NEXT_PUBLIC_SECURE_PLAYBACK=1 at build time.')
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  basePath,
  // Only reached when the separate preview no longer owns this URL.
  // Leave the Studio queue, API calls and unrelated paths alone.
  async redirects() {
    if (basePath || process.env.NEXT_PUBLIC_WORKSPACE !== '1') return []
    return [{
      source: '/workspace-preview/projects/:path*',
      destination: '/projects/:path*',
      permanent: false,
    }]
  },
  output: 'standalone',
  poweredByHeader: false,
  images: {
    remotePatterns: [
      {
        protocol: 'http',
        hostname: 'localhost',
        port: '9000',
      },
    ],
  },
}

module.exports = nextConfig
