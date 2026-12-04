/**
 * Test recordings sent in from debug watch builds (Mobile: lib/watchDiagnostics.ts,
 * supabase_watch_diagnostics.sql). Stored gzip-compressed exactly as the watch compressed
 * them; this turns one back into the watch's CSV and checks it is that very file.
 * No React here, so it can be checked in Node (Mobile/scripts/test-watch-diagnostics.mjs).
 */

export const WATCH_DIAG_BUCKET = 'watch-diagnostics'

async function sha256Hex(bytes) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * The CSV inside a downloaded .csv.gz, checked against the SHA-256 and size the watch
 * computed before sending. Throws if anything differs.
 */
export async function restoreRecording(gzBytes, { sha256, rawBytes }) {
  const stream = new Blob([gzBytes]).stream().pipeThrough(new DecompressionStream('gzip'))
  const csv = new Uint8Array(await new Response(stream).arrayBuffer())
  if (rawBytes != null && csv.length !== Number(rawBytes)) {
    throw new Error(`Size differs from the watch's: ${csv.length} bytes, expected ${rawBytes}`)
  }
  const got = await sha256Hex(csv)
  if (got !== sha256) throw new Error(`Checksum differs from the watch's (${got.slice(0, 12)}… vs ${String(sha256).slice(0, 12)}…)`)
  return csv
}
