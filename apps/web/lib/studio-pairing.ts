import type { pair } from './character-scan'

export type StudioConnection = Awaited<ReturnType<typeof pair>>

// IndexedDB can clone non-extractable CryptoKeys directly in WebKit.
// Never serialize the pairing code or put it in the persisted API cache.
export function studioPairing(user: string, change?: StudioConnection | null): Promise<StudioConnection | undefined> {
  return new Promise((resolve, reject) => {
    if (!user || change?.key.extractable) return reject(Error('Invalid pairing.'))
    const request = indexedDB.open('ff-workspace-studio', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('accounts')
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(Error('Studio storage unavailable.'))
    request.onsuccess = () => {
      const db = request.result
      try {
        const transaction = db.transaction('accounts', change === undefined ? 'readonly' : 'readwrite')
        const store = transaction.objectStore('accounts')
        const read = change === undefined ? store.get(user) : undefined
        if (change === null) store.delete(user)
        else if (change) store.put({key:change.key,channel:change.channel},user)
        transaction.onabort = () => reject(transaction.error)
        transaction.oncomplete = () => {
          const result = read?.result
          if (result && (!/^[0-9a-f]{64}$/.test(result.channel) ||
            !(result.key instanceof CryptoKey) || result.key.extractable || result.key.algorithm.name !== 'AES-GCM')) {
            reject(Error('Unreadable pairing.'))
          } else resolve(result)
        }
      } catch (error) {
        reject(error)
      } finally {
        db.close()
      }
    }
  })
}
