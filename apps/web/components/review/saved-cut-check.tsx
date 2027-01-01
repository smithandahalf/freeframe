import * as React from 'react'
import { checkSavedCut, type Cut } from '@/lib/character-archive'
import { studioPairing } from '@/lib/studio-pairing'

export function SavedCutCheck({owner, project, asset, version}: Cut & {owner:string}) {
  const [result, setResult] = React.useState<Awaited<ReturnType<typeof checkSavedCut>> & {paired:boolean} | 'error'>()
  React.useEffect(() => {
    let active = true
    Promise.all([checkSavedCut(owner, {project, asset, version}), studioPairing(owner)])
      .then(([saved, connection]) => { if (active) setResult({...saved, paired:!!connection}) })
      .catch(() => { if (active) setResult('error') })
    return () => { active = false }
  }, [owner, project, asset, version])
  if (!result) return <p role="status">Checking saved work on this device…</p>
  if (result === 'error') return <p role="alert">Could not verify all saved work. Keep this app’s data and original analysis intact.</p>
  const r = result.report
  return <section className="space-y-3 overflow-y-auto p-3 text-sm text-text-secondary">
    <h3 className="font-semibold text-text-primary">This cut on this device</h3>
    {r ? <>
      <p>Readable analysis · Face samples {r.faces} · Voice samples {r.voices}</p>
      <p>Labels {r.names} · Decisions {r.decisions} · Ignores {r.ignored}</p>
      <p>Portraits {r.portraits} · Additional face positions {r.positions} · {r.wardrobe ? 'Wardrobe data saved' : 'No wardrobe data'}</p>
      {r.awaitingReceipt && <p role="alert">Some labels or decisions have no matching project save receipt. Keep this device’s data.</p>}
    </> : <p>No saved analysis here. Check the original browser or Review app before starting a new analysis.</p>}
    {result.ticket && <p>A scan ticket is still saved for this cut.</p>}
    <p>{result.paired ? 'Studio pairing saved' : 'No saved Studio pairing'}</p>
    <p>This check only reads local data. It does not verify a server backup.</p>
  </section>
}
