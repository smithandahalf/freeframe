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
