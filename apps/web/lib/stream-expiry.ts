/**
 * When a stream or file address stops working, read from the address itself
 * (fork): a presigned address says when it was signed and for how long (an
 * hour, for a plain file); an HLS address carries a token with its expiry (a
 * day). Milliseconds since 1970, or null: it doesn't say.
 */
export function expiresAt(url: string): number | null {
  let q: URLSearchParams
  try {
    q = new URL(url, 'http://relative.invalid').searchParams
  } catch {
    return null
  }
  // S3 signature v4.
  const signed = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/.exec(q.get('X-Amz-Date') ?? '')
  const seconds = Number(q.get('X-Amz-Expires') || NaN)
  if (signed && Number.isFinite(seconds)) {
    const [y, mo, d, h, mi, s] = signed.slice(1).map(Number)
    return Date.UTC(y, mo - 1, d, h, mi, s) + seconds * 1000
  }
  // S3 signature v2.
  const v2 = Number(q.get('Expires') || NaN)
  if (q.has('Signature') && Number.isFinite(v2)) return v2 * 1000
  // Our HLS token, a JWT.
  const body = q.get('token')?.split('.')[1]
  if (body) {
    try {
      const { exp } = JSON.parse(atob(body.replace(/-/g, '+').replace(/_/g, '/'))) as { exp?: unknown }
      if (typeof exp === 'number' && Number.isFinite(exp)) return exp * 1000
    } catch {
      // Not one of ours.
    }
  }
  return null
}

/** An address this close to its end is as good as over. */
const MARGIN_MS = 2 * 60 * 1000

/** Known to work for a while yet. False when it has run out, and when it doesn't say. */
export function stillGood(expires: number | null): boolean {
  return expires !== null && expires - Date.now() > MARGIN_MS
}
