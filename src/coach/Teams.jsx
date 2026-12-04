import { useState } from 'react'
import { PageHeader } from './ui'
import { createTeam, newTeamCode, renameTeam } from './coachTeams'

/**
 * The coach's teams and their join codes. Athletes type a team's code in the mobile app
 * when they sign up and are then on that team only.
 */
export function Teams({ t, onOpen }) {
  const { teams, activeTeamId, reload, error: loadError } = t
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(null) // team id, or 'new'
  const [error, setError] = useState(null)
  const [notice, setNotice] = useState(null)
  const [renaming, setRenaming] = useState(null) // { id, value }
  const [copied, setCopied] = useState(null)

  const run = async (key, fn) => {
    setBusy(key); setError(null); setNotice(null)
    try { await fn() } catch (e) { setError(e.message) } finally { setBusy(null) }
  }

  const create = (e) => {
    e.preventDefault()
    if (!name.trim()) return
    run('new', async () => {
      const team = await createTeam(name)
      setName('')
      await reload()
      t.setActiveTeamId(team.id)
      setNotice(`${team.name} created. Its code is ${team.joinCode}: athletes enter it when they sign up.`)
    })
  }

  const regenerate = (team) => {
    if (!window.confirm(`Make a new code for ${team.name}? ${team.joinCode} stops working. Athletes already on the team stay on it.`)) return
    run(team.id, async () => {
      const code = await newTeamCode(team.id)
      await reload()
      setNotice(`${team.name}'s new code is ${code}.`)
    })
  }

  const saveRename = (team) => {
    const value = renaming?.value?.trim()
    if (!value || value === team.name) { setRenaming(null); return }
    run(team.id, async () => { await renameTeam(team.id, value); setRenaming(null); await reload() })
  }

  const copy = async (team) => {
    try {
      await navigator.clipboard.writeText(team.joinCode)
      setCopied(team.id)
      setTimeout(() => setCopied((c) => (c === team.id ? null : c)), 2000)
    } catch { setError('Copy is blocked in this browser; select the code and copy it instead.') }
  }

  return (
    <>
      <PageHeader crumb="Teams" title="Teams & codes" />
      <p className="text-muted mb-3" style={{ maxWidth: 640 }}>
        Each team has a code. Athletes enter it in the SmartLit app when they sign up and join that team only.
        You see one team at a time; switch teams at the top of the page.
      </p>

      {loadError && <div className="alert alert-warning">{loadError}</div>}
      {error && <div className="alert alert-danger">{error}</div>}
      {notice && <div className="alert alert-success">{notice}</div>}

      {teams && teams.length === 0 && !loadError && (
        <div className="alert alert-info"><b>Create your first team.</b> Athletes need its code to join, and your other pages stay empty until they do.</div>
      )}

      <div className="row g-3 mb-4">
        {(teams || []).map((team) => (
          <div className="col-12 col-md-6 col-xl-4" key={team.id}>
            <div className={`sa-card p-3 h-100${team.id === activeTeamId ? ' border border-success' : ''}`}>
              {renaming?.id === team.id ? (
                <div className="d-flex gap-2 mb-2">
                  <input className="form-control form-control-sm" value={renaming.value} autoFocus maxLength={60}
                    aria-label="Team name"
                    onChange={(e) => setRenaming({ id: team.id, value: e.target.value })}
                    onKeyDown={(e) => { if (e.key === 'Enter') saveRename(team); if (e.key === 'Escape') setRenaming(null) }} />
                  <button className="btn btn-sm btn-success" onClick={() => saveRename(team)} disabled={busy === team.id}>Save</button>
                </div>
              ) : (
                <div className="sa-card-title">{team.name}</div>
              )}
              <div className="sa-card-sub">
                {team.athleteCount === 1 ? '1 athlete' : `${team.athleteCount} athletes`}
                {team.id === activeTeamId ? ' · showing now' : ''}
              </div>
              <div className="small text-muted mt-3">Team code</div>
              <div className="fs-3 fw-bold" style={{ letterSpacing: '0.12em', fontVariantNumeric: 'tabular-nums' }}>{team.joinCode}</div>
              <div className="d-flex flex-wrap gap-2 mt-2">
                <button className="btn btn-sm btn-outline-success" onClick={() => copy(team)}>
                  <i className={`bi ${copied === team.id ? 'bi-check2' : 'bi-clipboard'} me-1`} />{copied === team.id ? 'Copied' : 'Copy code'}
                </button>
                <button className="btn btn-sm btn-outline-secondary" onClick={() => regenerate(team)} disabled={busy === team.id}>
                  <i className="bi bi-arrow-repeat me-1" />New code
                </button>
                <button className="btn btn-sm btn-outline-secondary" onClick={() => setRenaming({ id: team.id, value: team.name })} disabled={busy === team.id}>
                  <i className="bi bi-pencil me-1" />Rename
                </button>
                {team.id !== activeTeamId && (
                  <button className="btn btn-sm btn-link" onClick={() => onOpen(team.id)}>Show this team</button>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>

      <form className="sa-card p-3" style={{ maxWidth: 480 }} onSubmit={create}>
        <div className="sa-card-title mb-2">New team</div>
        <label className="form-label small" htmlFor="new-team-name">Team name</label>
        <div className="d-flex gap-2">
          <input id="new-team-name" className="form-control" placeholder="e.g. Men's Varsity" maxLength={60}
            value={name} onChange={(e) => setName(e.target.value)} disabled={busy === 'new'} />
          <button className="btn btn-success text-nowrap" type="submit" disabled={busy === 'new' || !name.trim()}>
            {busy === 'new' ? <span className="spinner-border spinner-border-sm" /> : <><i className="bi bi-plus-lg me-1" />Create</>}
          </button>
        </div>
      </form>
    </>
  )
}
