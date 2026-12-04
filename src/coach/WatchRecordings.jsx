import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase } from '../supabaseClient'
import { PageHeader } from './ui'
import { WATCH_DIAG_BUCKET, restoreRecording } from './watchRecordingFile'

function saveFile(bytes, name, type) {
  const url = URL.createObjectURL(new Blob([bytes], { type }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

const kb = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`)
const when = (t) => new Date(t).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

/**
 * Developers only: raw sensor recordings that testers sent in from debug watch builds
 * (supabase_watch_diagnostics.sql), by athlete and session. "CSV" downloads the very file
 * the watch recorded (checked against the watch's SHA-256), ready for Watch/diagnostics.
 */
export function WatchRecordings() {
  const [rows, setRows] = useState(null)
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState({})
  const [fileError, setFileError] = useState({})
  const [athlete, setAthlete] = useState('all')

  const load = useCallback(async () => {
    setError(null)
    const { data, error: e } = await supabase
      .from('tbl_watch_diagnostics')
      .select('id, user_id, athlete_name, watch_id, file_name, session_sid, session_title, raw_bytes, gz_bytes, sha256, storage_path, uploaded_at')
      .order('uploaded_at', { ascending: false })
      .limit(1000)
    if (e) setError(e.message)
    else setRows(data)
  }, [])
  useEffect(() => { load() }, [load])

  const athletes = useMemo(() => {
    const m = new Map()
    for (const r of rows || []) if (!m.has(r.user_id)) m.set(r.user_id, r.athlete_name || r.user_id.slice(0, 8))
    return [...m]
  }, [rows])

  // Athlete -> session -> files (oldest recording first within a session)
  const groups = useMemo(() => {
    const g = new Map()
    for (const r of rows || []) {
      if (athlete !== 'all' && r.user_id !== athlete) continue
      const key = `${r.user_id}|${r.session_sid || 'none'}`
      if (!g.has(key)) g.set(key, { key, row: r, files: [] })
      g.get(key).files.push(r)
    }
    for (const x of g.values()) x.files.sort((a, b) => a.file_name.localeCompare(b.file_name))
    return [...g.values()]
  }, [rows, athlete])

  const download = async (r, asCsv) => {
    setBusy((b) => ({ ...b, [r.id]: true }))
    setFileError((f) => ({ ...f, [r.id]: null }))
    try {
      const { data, error: e } = await supabase.storage.from(WATCH_DIAG_BUCKET).download(r.storage_path)
      if (e) throw e
      const gz = new Uint8Array(await data.arrayBuffer())
      if (asCsv) saveFile(await restoreRecording(gz, { sha256: r.sha256, rawBytes: r.raw_bytes }), r.file_name, 'text/csv')
      else saveFile(gz, `${r.file_name}.gz`, 'application/gzip')
    } catch (e) {
      setFileError((f) => ({ ...f, [r.id]: e.message || String(e) }))
    } finally {
      setBusy((b) => ({ ...b, [r.id]: false }))
    }
  }

  const downloadAll = async (files) => {
    for (const r of files) await download(r, true)
  }

  return (
    <>
      <PageHeader crumb="Developer" title="Watch recordings">
        {athletes.length > 1 && (
          <select className="form-select form-select-sm sa-select" style={{ width: 'auto' }} value={athlete} onChange={(e) => setAthlete(e.target.value)} aria-label="Athlete">
            <option value="all">All athletes</option>
            {athletes.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        )}
        <button className="btn btn-sm btn-outline-secondary" onClick={load}><i className="bi bi-arrow-clockwise me-1" />Refresh</button>
      </PageHeader>
      <p className="text-muted small mb-3">
        Raw sensor recordings that testers sent from debug watch builds (phone app: Profile › Smartwatch › Send test recordings).
        <b> CSV</b> is the exact file the watch wrote, checked against its SHA-256: put it in <code>Watch/diagnostics/</code> to replay it.
      </p>
      {error && <div className="alert alert-danger">Could not load recordings: {error}</div>}
      {!rows && !error && <div className="text-center py-5 text-muted"><div className="spinner-border text-success" /></div>}
      {rows && groups.length === 0 && <div className="sa-card p-4 text-muted">No recordings sent in yet.</div>}
      {groups.map((g) => (
        <div className="sa-card p-3 mb-3" key={g.key}>
          <div className="d-flex flex-wrap justify-content-between align-items-start gap-2 mb-2">
            <div>
              <div className="sa-card-title">{g.row.athlete_name || 'Athlete'} · {g.row.session_title || (g.row.session_sid ? 'Session' : 'Recorded before session tagging')}</div>
              <div className="sa-card-sub">
                Run {g.row.session_sid || '—'} · watch {g.row.watch_id} · sent {when(g.row.uploaded_at)}
              </div>
            </div>
            <button className="btn btn-sm btn-outline-success" onClick={() => downloadAll(g.files)}><i className="bi bi-download me-1" />All CSVs</button>
          </div>
          <div className="table-responsive">
            <table className="table sa-table sa-nowrap mb-0">
              <thead><tr><th>File</th><th>Size</th><th>Sent</th><th>SHA-256</th><th aria-label="Download" /></tr></thead>
              <tbody>
                {g.files.map((r) => (
                  <tr key={r.id}>
                    <td><code>{r.file_name}</code>{fileError[r.id] && <div className="text-danger small">{fileError[r.id]}</div>}</td>
                    <td>{kb(r.raw_bytes)} <span className="text-muted small">({kb(r.gz_bytes)} gz)</span></td>
                    <td>{when(r.uploaded_at)}</td>
                    <td><code className="small" title={r.sha256}>{r.sha256.slice(0, 12)}…</code></td>
                    <td className="text-end">
                      <button className="btn btn-sm btn-success me-1" disabled={busy[r.id]} onClick={() => download(r, true)}>
                        {busy[r.id] ? <span className="spinner-border spinner-border-sm" /> : <><i className="bi bi-filetype-csv me-1" />CSV</>}
                      </button>
                      <button className="btn btn-sm btn-outline-secondary" disabled={busy[r.id]} onClick={() => download(r, false)} title="Compressed file as stored">.gz</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ))}
    </>
  )
}
