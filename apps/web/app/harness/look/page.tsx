'use client'

/**
 * A quick look on its own (fork), for the browser tests: nothing else on the
 * page asks for the clip, so a test can hold back exactly what it needs. Off
 * unless the app was built with NEXT_PUBLIC_PLAYER_HARNESS=1.
 *
 *   ?shot=<first>-<last>   frames of the numbered clip (23.976, 48 a segment)
 */
import * as React from 'react'
import { notFound } from 'next/navigation'
import { ShotPreview as After } from '@/components/editorial/shot-preview'
import { ShotPreview as Tested } from '@/components/editorial/shot-preview-tested'
import { ShotPreview as Before } from '@/components/editorial/shot-preview-before'

const F = 1 / 24

export default function LookHarness() {
  if (process.env.NEXT_PUBLIC_PLAYER_HARNESS !== '1') notFound()
  return <Look />
}

function Look() {
  const [shot, setShot] = React.useState<[number, number] | null>(null)
  React.useEffect(() => {
    const t = setTimeout(() => {
      const [a, z] = (new URLSearchParams(window.location.search).get('shot') ?? '100-111').split('-').map(Number)
      setShot([a, z])
    }, 0)
    return () => clearTimeout(t)
  }, [])
  if (!shot) return null
  const [a, z] = shot
  const ui = new URLSearchParams(window.location.search).get('ui')
  const ShotPreview = ui === 'before' ? Before : ui === 'tested' ? Tested : After
  return (
    <ShotPreview
      assetId=""
      versionId={undefined}
      src="/harness/ladder/r24/master.m3u8"
      fps={1 / F}
      shot={{ key: `${a}`, title: `Frames ${a} to ${z}`, start: (a + 0.5) * F, end: (z + 1) * F, frames: z + 1 - a }}
      onClose={() => {}}
    />
  )
}
