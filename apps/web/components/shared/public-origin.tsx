'use client'

/** Learns the server's public address once the app opens (fork, lib/public-url). */
import * as React from 'react'
import { loadPublicOrigin } from '@/lib/public-url'

export function PublicOrigin() {
  React.useEffect(() => {
    void loadPublicOrigin()
  }, [])
  return null
}
