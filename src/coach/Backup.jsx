import { useRef, useState } from 'react'
import { supabase } from '../supabaseClient'
import { PageHeader } from './ui'

/**
 * Backup & restore (supabase_backup.sql). Backup saves the coach's teams, athletes,
 * sessions, attendance, results and shared injuries to a JSON file. Restore only puts
 * back records that are missing since the backup; nothing that is there now is changed
 * or deleted. Files are signed by the database: an edited file, or another account's
 * backup, is refused.
 */

const LABELS = {
  coaches: 'Your account',
  teams: 'Teams',
  athletes: 'Athletes',
  sessions: 'Sessions',
  attendees: 'Attendance records',
  metrics: 'Session results',
  injuries: 'Injury records',
}

const when = (iso) =>
  iso ? new Date(iso).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) : '—'

/** Readable message for errors from the backup functions. */
function backupError(err) {
  const msg = err?.message || String(err)
  if (/sa_backup_(export|restore)|PGRST202|function .* does not exist/i.test(msg)) {
    return 'Backup isn’t set up on the server yet (supabase_backup.sql has not been run).'
  }
  return msg
}

function saveJson(name, obj) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' }))
  const a = Object.assign(document.createElement('a'), { href: url, download: name })
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

export function Backup({ onRestored }) {
  const [busy, setBusy] = useState(null) // 'backup' | 'restore' | null
  const [message, setMessage] = useState(null) // { type: 'success' | 'danger', text }
  const [lastBackup, setLastBackup] = useState(null)
  const [pending, setPending] = useState(null) // backup file waiting for confirmation
  const [result, setResult] = useState(null)
  const fileRef = useRef(null)

  const makeBackup = async () => {
    setBusy('backup')
    setMessage(null)
    setResult(null)
    try {
      const { data, error } = await supabase.rpc('sa_backup_export', { p_scope: 'coach' })
      if (error) throw error
      const stamp = (data.created_at || new Date().toISOString()).slice(0, 16).replace(/[:T]/g, '-')
      saveJson(`SmartLit_team_backup_${stamp}.json`, data)
      setLastBackup(data)
      setMessage({ type: 'success', text: 'Backup saved to your Downloads. Keep it somewhere safe: it contains your athletes’ data.' })
    } catch (err) {
      setMessage({ type: 'danger', text: `Could not make the backup: ${backupError(err)}` })
    } finally {
      setBusy(null)
    }
  }

  const pickFile = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setMessage(null)
    setResult(null)
    try {
      const backup = JSON.parse(await file.text())
      if (backup?.kind !== 'smartlit-backup' || typeof backup.data !== 'string') {
        throw new Error('This is not a SmartLit backup file.')
      }
      if (backup.scope !== 'coach') {
        throw new Error('This is an athlete’s backup. Athletes restore their own backups in the mobile app.')
      }
      setPending({ name: file.name, backup })
    } catch (err) {
      setMessage({ type: 'danger', text: err instanceof SyntaxError ? 'This file can’t be read as a backup.' : err.message })
    }
  }

  const restore = async () => {
    if (!pending) return
    setBusy('restore')
    setMessage(null)
    try {
      const { data, error } = await supabase.rpc('sa_backup_restore', { p_backup: pending.backup })
      if (error) throw error
      setResult(data)
      setPending(null)
      const total = Object.values(data?.added || {}).reduce((s, n) => s + n, 0)
      setMessage({
        type: 'success',
        text: total ? `Restored ${total} missing record${total === 1 ? '' : 's'}.` : 'Nothing was missing: everything in the backup is already there.',
      })
      if (total) onRestored?.()
    } catch (err) {
      setMessage({ type: 'danger', text: `Could not restore: ${backupError(err)}` })
    } finally {
      setBusy(null)
    }
  }

  const counts = pending?.backup?.counts || {}

  return (
    <>
      <PageHeader crumb="Backup & restore" title="Backup & restore" />

      {message && <div className={`alert alert-${message.type}`}>{message.text}</div>}

      <div className="row g-3">
        <div className="col-lg-6">
          <div className="sa-card p-4 h-100">
            <div className="d-flex align-items-center gap-2 mb-2">
              <i className="bi bi-cloud-download fs-4 text-sa" />
              <div className="sa-card-title">Back up</div>
            </div>
            <p className="text-muted small mb-3">
              Saves all your teams to a file: athletes, sessions, attendance, session results and the injuries
              athletes share with you. Passwords are never included.
            </p>
            <button className="btn btn-sa" onClick={makeBackup} disabled={busy !== null} id="backup-btn">
              {busy === 'backup' ? <><span className="spinner-border spinner-border-sm me-2" />Making backup…</> : <><i className="bi bi-download me-1" />Download backup</>}
            </button>
            {lastBackup && (
              <div className="small text-muted mt-3">
                Last backup {when(lastBackup.created_at)}:{' '}
                {Object.entries(lastBackup.counts || {}).map(([k, n]) => `${n} ${(LABELS[k] || k).toLowerCase()}`).join(', ')}
              </div>
            )}
          </div>
        </div>

        <div className="col-lg-6">
          <div className="sa-card p-4 h-100">
            <div className="d-flex align-items-center gap-2 mb-2">
              <i className="bi bi-arrow-counterclockwise fs-4 text-sa" />
              <div className="sa-card-title">Restore</div>
            </div>
            <p className="text-muted small mb-3">
              Puts back records that were deleted since the backup was made. Nothing that is there now is
              changed or removed. Only your own backups can be restored.
            </p>
            <input ref={fileRef} type="file" accept=".json,application/json" className="d-none" onChange={pickFile} />
            <button className="btn btn-outline-success" onClick={() => fileRef.current?.click()} disabled={busy !== null} id="restore-pick-btn">
              <i className="bi bi-folder2-open me-1" />Choose backup file…
            </button>

            {pending && (
              <div className="border rounded-3 p-3 mt-3">
                <div className="fw-semibold mb-1">{pending.name}</div>
                <div className="small text-muted mb-2">Made {when(pending.backup.created_at)}</div>
                <ul className="small mb-3 ps-3">
                  {Object.entries(counts).map(([k, n]) => <li key={k}>{LABELS[k] || k}: {n}</li>)}
                </ul>
                <div className="d-flex gap-2">
                  <button className="btn btn-sa" onClick={restore} disabled={busy !== null} id="restore-confirm-btn">
                    {busy === 'restore' ? <><span className="spinner-border spinner-border-sm me-2" />Restoring…</> : 'Restore missing records'}
                  </button>
                  <button className="btn btn-outline-secondary" onClick={() => setPending(null)} disabled={busy !== null}>Cancel</button>
                </div>
              </div>
            )}

            {result && (
              <div className="table-responsive mt-3">
                <table className="table sa-table mb-0">
                  <thead><tr><th>Records</th><th className="text-end">In backup</th><th className="text-end">Restored</th></tr></thead>
                  <tbody>
                    {Object.keys(result.in_backup || {}).map((k) => (
                      <tr key={k}>
                        <td>{LABELS[k] || k}</td>
                        <td className="text-end">{result.in_backup[k]}</td>
                        <td className="text-end fw-semibold">{result.added?.[k] ?? 0}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>
    </>
  )
}
