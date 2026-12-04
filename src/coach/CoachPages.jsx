import { useCallback, useEffect, useRef, useState } from 'react'
import { PageHeader, StatRow, Badge, Avatar } from './ui'
import { FATIGUE_LEVELS } from './fatigue'
import { readinessBadge, readinessOf, acwrBarClass, metricsForSession, saveJerseyNumber, sessionEnded, JERSEY_NUMBER_PATTERN } from './useCoachData'
import { moveAthleteToTeam, removeAthleteFromTeam } from './coachTeams'
import { cleanTime, locationLabel, niceDate, statusBadge } from './format'
import { SessionDetail } from './SessionDetail'
import { LiveNow } from './LiveNow'
import { isLiveNow } from './liveData'
import { AddSession } from './AddSession'
import { supabase } from '../supabaseClient'
import { changeAthletePhoto } from './profilePhoto'

const acwrColor = (v) => (v == null ? '' : acwrBarClass(v))
const teamZoneClass = { 'High load': 'text-danger-sa', Elevated: 'text-warn', Undertraining: 'text-warn', Optimal: 'text-sa' }
const fmt = (n, p = 1) => (n == null ? '—' : Number(n).toFixed(p))
const readinessEl = (r) => <Badge color={readinessBadge[r]} dot>{r}</Badge>
const fatigueEl = (f) => (
  <span title={f.factors.map((x) => `${x.label}: ${x.points}/${x.max} — ${x.detail}`).join(String.fromCharCode(10))}>
    <Badge color={FATIGUE_LEVELS[f.level].badge} dot>{f.score != null ? `${f.score} · ${f.label}` : f.label}</Badge>
  </span>
)
const Empty = ({ cols, text }) => (
  <tr><td colSpan={cols} className="text-center text-muted py-4">{text}</td></tr>
)
const timeOf = (t) => (t ? new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : '—')

const Select = ({ value, onChange, options }) => (
  <select className="form-select sa-select" value={value} onChange={(e) => onChange(e.target.value)}>
    {options.map((o) => <option key={o.value ?? o} value={o.value ?? o}>{o.label ?? o}</option>)}
  </select>
)

/* ------------------------------ Dashboard ------------------------------ */
export function Dashboard({ d, go }) {
  const max = Math.max(1, ...d.weekly.map((x) => x.au))
  const total = d.roster.length || 1
  const rd = [
    { label: 'Optimal (0.80–1.30)', color: '#10a37f', n: d.counts.Optimal },
    { label: 'Elevated (1.31–1.50)', color: '#f5a623', n: d.counts.Elevated },
    { label: 'High load (above 1.50)', color: '#dc3545', n: d.counts['High load'] },
    { label: 'Undertraining (below 0.80)', color: '#2196f3', n: d.counts.Undertraining },
    { label: 'Building baseline (< 28 days)', color: '#14b8a6', n: d.counts['Building baseline'] },
    { label: 'No data', color: '#9ca3af', n: d.counts['No data'] },
  ]
  const attention = [...d.roster].sort((a, b) => (b.fatigue.score ?? -1) - (a.fatigue.score ?? -1) || (b.acwr ?? -1) - (a.acwr ?? -1)).slice(0, 5)
  return (
    <>
      <PageHeader crumb="Dashboard" title="Team overview" />
      <LiveNow
        d={d}
        onOpenSession={(id, athleteId) => {
          go('sessions')
          // Sessions opens the session named in the address when it mounts
          window.history.replaceState(null, '', `#session-${id}${athleteId != null ? `-athlete-${athleteId}` : ''}`)
        }}
      />
      <StatRow items={[
        { label: 'Active this week', value: `${d.activeWk}/${d.roster.length}`, note: '≥1 recorded session', noteClass: 'text-sa' },
        { label: 'Avg session load', value: `${fmt(d.avgSessionLoad)} AU`, note: 'last 7 days' },
        { label: 'Team ACWR', value: fmt(d.teamAcwr, 2), note: d.teamAcwr == null ? 'not enough data' : `● ${readinessOf(d.teamAcwr).toLowerCase()}`, noteClass: teamZoneClass[readinessOf(d.teamAcwr)] || '' },
        { label: 'Flagged athletes', value: d.flagged.length, note: 'high load', noteClass: d.flagged.length ? 'text-danger-sa' : 'text-sa' },
      ]} />

      <div className="row g-3 mb-3">
        <div className="col-lg-7">
          <div className="sa-card p-3 h-100">
            <div className="sa-card-title">Weekly training load — team</div>
            <div className="sa-card-sub mb-3">Player load in arbitrary units (AU), last 7 days</div>
            <div className="sa-bars">
              {d.weekly.map((x, i) => (
                <div className="sa-bar-col" key={i}>
                  <div className="sa-bar-val">{x.au}</div>
                  <div className="sa-bar" style={{ height: `${Math.max(3, (x.au / max) * 120)}px` }} title={`${x.au} AU`} />
                  <div className="sa-bar-lab">{x.day}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
        <div className="col-lg-5">
          <div className="sa-card p-3 h-100">
            <div className="sa-card-title">Readiness distribution</div>
            <div className="sa-card-sub mb-3">Decision-support estimate</div>
            {rd.map((r) => (
              <div className="mb-3" key={r.label}>
                <div className="d-flex justify-content-between fw-semibold small mb-1"><span>{r.label}</span><span>{r.n}</span></div>
                <div className="sa-progress"><span style={{ width: `${(r.n / total) * 100}%`, background: r.color }} /></div>
              </div>
            ))}
            <div className="sa-foot">Estimates from workload signals (ACWR). Not a medical assessment.</div>
          </div>
        </div>
      </div>

      <div className="sa-card p-3 mb-3">
        <div className="d-flex justify-content-between mb-2">
          <div className="sa-card-title"><i className="bi bi-bell-fill me-2 text-sa" />Alerts</div>
          <span className="small text-muted">{d.alerts.length} active</span>
        </div>
        {d.alerts.length === 0 && <div className="text-muted small py-2">No alerts: no athlete has unusually high load, needs recovery or has data waiting to sync.</div>}
        {d.alerts.slice(0, 8).map((al, i) => (
          <div key={i} className="d-flex align-items-start gap-2 py-2 border-top">
            <Badge color={al.color}><i className={`bi ${al.icon}`} /></Badge>
            <div className="flex-grow-1">
              <div className="fw-semibold small">{al.title}{al.athlete ? ` — ${al.athlete.name}` : ''}</div>
              <div className="small text-muted">{al.text}</div>
            </div>
          </div>
        ))}
        {d.alerts.length > 8 && <div className="small text-muted mt-1">+{d.alerts.length - 8} more</div>}
      </div>

      <div className="sa-card p-3">
        <div className="d-flex justify-content-between mb-2">
          <div className="sa-card-title">Athletes needing attention</div>
          <a href="#athletes" className="sa-link small" onClick={(e) => { e.preventDefault(); go('athletes') }}>View all athletes →</a>
        </div>
        <div className="table-responsive">
          <table className="table sa-table">
            <thead><tr><th>Athlete</th><th>Gender</th><th>Sessions (wk)</th><th>Load 7d (AU)</th><th>ACWR</th><th>Readiness</th><th>Fatigue</th></tr></thead>
            <tbody>
              {attention.length === 0 && <Empty cols={7} text="No athletes registered yet." />}
              {attention.map((a) => (
                <tr key={a.id}>
                  <td><div className="d-flex align-items-center gap-2"><Avatar ini={a.ini} src={a.photo} small /><span className="sa-link">{a.name}</span></div></td>
                  <td>{a.gender || '—'}</td>
                  <td className="text-warn fw-semibold">{a.sessionsWk}</td>
                  <td>{fmt(a.load7)}</td>
                  <td>{fmt(a.acwr, 2)}</td>
                  <td>{readinessEl(a.readiness)}</td>
                  <td>{fatigueEl(a.fatigue)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  )
}

/* ------------------------------ Athletes ------------------------------ */

/** Jersey number cell: click to assign/change, Enter saves, Esc cancels, empty clears. */
function JerseyCell({ athlete, roster, onSaved }) {
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState('')
  const [error, setError] = useState(null)
  const [saving, setSaving] = useState(false)

  const current = athlete.jersey_number ?? null
  const v = value.trim()
  const holder = v ? roster.find((r) => r.jersey_number === v && r.id !== athlete.id) : null
  const problem = v && !JERSEY_NUMBER_PATTERN.test(v)
    ? 'Use 0, 00, or 1–99'
    : holder ? `Worn by ${holder.name}` : error

  const start = () => { setValue(current ?? ''); setError(null); setEditing(true) }
  const save = async () => {
    if (holder || (v && !JERSEY_NUMBER_PATTERN.test(v))) return
    if ((v || null) === current) { setEditing(false); return }
    setSaving(true); setError(null)
    try {
      await saveJerseyNumber(athlete.id, v || null)
      setEditing(false)
      onSaved?.()
    } catch (err) {
      setError(err.message)
    } finally { setSaving(false) }
  }

  if (!editing) {
    return (
      <button type="button" className="btn btn-sm btn-outline-secondary fw-bold" onClick={start}
        title={current ? 'Change jersey number' : 'Assign jersey number'}>
        {current ? `#${current}` : '#—'}
      </button>
    )
  }
  return (
    <div style={{ minWidth: 110 }}>
      <div className="input-group input-group-sm">
        <span className="input-group-text">#</span>
        <input
          className={`form-control ${problem ? 'is-invalid' : ''}`}
          value={value}
          autoFocus
          inputMode="numeric"
          maxLength={2}
          disabled={saving}
          placeholder="—"
          onChange={(e) => setValue(e.target.value.replace(/[^0-9]/g, '').slice(0, 2))}
          onKeyDown={(e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') setEditing(false) }}
          onBlur={() => { if (!saving && !problem) save() }}
        />
      </div>
      {problem && <div className="small text-danger mt-1">{problem}</div>}
    </div>
  )
}

/**
 * Team cell: the athlete's team. A coach with several teams can move the athlete to another
 * of them; "Remove" takes the athlete off the team (they can join again with a team code).
 */
function TeamCell({ athlete, teams, onSaved }) {
  const [error, setError] = useState(null)
  const [saving, setSaving] = useState(false)
  const run = async (fn) => {
    setSaving(true); setError(null)
    try { await fn(); onSaved?.() } catch (err) { setError(err.message) } finally { setSaving(false) }
  }
  const move = (teamId) => {
    if (!teamId || teamId === athlete.team_id) return
    const to = (teams || []).find((t) => t.id === teamId)?.name || 'the other team'
    if (!window.confirm(`Move ${athlete.name || 'this athlete'} to ${to}? They will show under ${to} from now on.`)) return
    run(() => moveAthleteToTeam(athlete.id, teamId))
  }
  const remove = () => {
    if (!window.confirm(`Remove ${athlete.name || 'this athlete'} from the team? You will no longer see their training. They can join a team again with a team code.`)) return
    run(() => removeAthleteFromTeam(athlete.id))
  }
  return (
    <div className="d-flex align-items-center gap-1" style={{ minWidth: 150 }}>
      {teams && teams.length > 1 ? (
        <select className="form-select form-select-sm" aria-label="Team" value={athlete.team_id ?? ''} disabled={saving}
          onChange={(e) => move(Number(e.target.value))}>
          {teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      ) : (
        <span>{athlete.team || '—'}</span>
      )}
      <button type="button" className="btn btn-sm btn-link text-danger px-1" onClick={remove} disabled={saving} title="Remove from team" aria-label="Remove from team">
        <i className="bi bi-person-dash" />
      </button>
      {error && <div className="small text-danger">{error}</div>}
    </div>
  )
}

const injuryText = (list) => list.map((i) => `${i.injury}${i.body_part ? ` (${i.body_part})` : ''}${i.injured_on ? ` · ${i.injured_on}` : ''} · ${i.status}`).join(String.fromCharCode(10))

const avgOf = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null)
const longDay = (t) => (t ? new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—')
const minsOf = (sec) => (sec == null ? '—' : `${Math.floor(sec / 60)}m ${String(Math.round(sec % 60)).padStart(2, '0')}s`)

/** Everything known about one athlete: profile, workload and readiness, totals, injuries, recent sessions. */
function AthleteDetail({ a, d }) {
  const mine = d.metrics
    .filter((m) => m.athlete_id === a.id)
    .sort((x, y) => new Date(y.completed_at || y.created_at) - new Date(x.completed_at || x.created_at))
  const nums = (k) => mine.map((m) => Number(m[k])).filter((v) => Number.isFinite(v) && v > 0)
  const sum = (k) => nums(k).reduce((s, v) => s + v, 0)
  const avgHr = avgOf(nums('avg_heart_rate'))
  const peakHr = Math.max(0, ...nums('max_heart_rate'))
  const rpe = avgOf(mine.map((m) => Number(m.session_rpe)).filter((v) => Number.isFinite(v)))
  const meters = sum('meters')
  const bmi = a.height_cm && a.weight_kg ? a.weight_kg / (a.height_cm / 100) ** 2 : null
  const training = (d.progress || []).some((p) => p.athlete_id === a.id && isLiveNow(p, Date.now()))
  const topFactors = [...(a.fatigue.factors || [])].sort((x, y) => y.points / y.max - x.points / x.max).slice(0, 3)

  return (
    <div className="py-2">
      <div className="row g-3">
        <div className="col-lg-4">
          <div className="sa-card p-3 h-100">
            <div className="d-flex justify-content-between align-items-baseline mb-2">
              <div className="sa-card-title">Profile</div>
              {training && <Badge color="green" dot>Training now</Badge>}
            </div>
            <dl className="sa-kv">
              <dt>Full name</dt><dd>{[a.firstName, a.middleName, a.lastName].filter(Boolean).join(' ')}</dd>
              <dt>Username</dt><dd>{a.username || '—'}</dd>
              <dt>Jersey</dt><dd>{a.jersey_number != null && a.jersey_number !== '' ? `#${a.jersey_number}` : '—'}</dd>
              <dt>Team</dt><dd>{a.team || '—'}</dd>
              <dt>Position</dt><dd>{a.position || '—'}</dd>
              <dt>Gender</dt><dd>{a.gender || '—'}</dd>
              <dt>Birthdate</dt><dd>{a.birthdate ? `${longDay(a.birthdate + 'T00:00:00')} · ${a.age ?? '—'} yrs` : '—'}</dd>
              <dt>Height</dt><dd>{a.height_cm ? `${a.height_cm} cm` : '—'}</dd>
              <dt>Weight</dt><dd>{a.weight_kg ? `${a.weight_kg} kg` : '—'}</dd>
              <dt>BMI</dt><dd>{bmi ? bmi.toFixed(1) : '—'}</dd>
            </dl>
          </div>
        </div>
        <div className="col-lg-4">
          <div className="sa-card p-3 h-100">
            <div className="sa-card-title mb-2">Workload &amp; readiness</div>
            <dl className="sa-kv">
              <dt>Readiness</dt><dd>{readinessEl(a.readiness)}</dd>
              <dt>ACWR</dt><dd className={a.acwr != null ? teamZoneClass[readinessOf(a.acwr)] || '' : ''}>{a.acwr != null ? fmt(a.acwr, 2) : `building baseline (${a.baselineDays}/28 days)`}</dd>
              <dt>Acute load</dt><dd>{fmt(a.acute)} AU <span className="sa-card-sub">last 7 days</span></dd>
              <dt>Chronic load</dt><dd>{fmt(a.chronic)} AU <span className="sa-card-sub">weekly avg, 28 days</span></dd>
              <dt>Trend</dt><dd>{a.trend === 'rising' ? <span className="text-warn"><i className="bi bi-arrow-up-right me-1" />Rising</span> : 'Steady'}</dd>
              <dt>Fatigue</dt><dd>{fatigueEl(a.fatigue)}</dd>
              <dt>Advice</dt><dd>{a.focus}</dd>
            </dl>
            {topFactors.length > 0 && (
              <div className="mt-2">
                <div className="sa-card-sub mb-1">What drives the fatigue score</div>
                {topFactors.map((f) => (
                  <div key={f.key || f.label} className="mb-1">
                    <div className="d-flex justify-content-between small"><span>{f.label}</span><span className="sa-card-sub">{f.points}/{f.max}</span></div>
                    <div className="progress sa-lv-progress" role="progressbar" aria-label={f.label} aria-valuenow={f.points} aria-valuemin={0} aria-valuemax={f.max}>
                      <div className="progress-bar" style={{ width: `${Math.round((f.points / f.max) * 100)}%` }} />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
        <div className="col-lg-4">
          <div className="sa-card p-3 h-100">
            <div className="sa-card-title mb-2">Training totals</div>
            <dl className="sa-kv">
              <dt>Sessions</dt><dd>{mine.length} <span className="sa-card-sub">· {a.sessionsWk} this week</span></dd>
              <dt>Last session</dt><dd>{mine[0] ? `${longDay(mine[0].completed_at || mine[0].created_at)} · ${mine[0].session_title || 'Session'}` : '—'}</dd>
              <dt>Time trained</dt><dd>{mine.length ? `${Math.round(sum('total_seconds') / 60)} min` : '—'}</dd>
              <dt>Avg load</dt><dd>{mine.length ? `${fmt(a.avgLoad)} AU` : '—'}</dd>
              <dt>Avg effort</dt><dd>{rpe != null ? `RPE ${rpe.toFixed(1)} / 10` : '—'}</dd>
              <dt>Heart rate</dt><dd>{avgHr ? `${Math.round(avgHr)} bpm avg · ${peakHr} peak` : '—'}</dd>
              <dt>Distance</dt><dd>{meters ? (meters >= 1000 ? `${(meters / 1000).toFixed(2)} km` : `${Math.round(meters)} m`) : '—'}</dd>
              <dt>Steps</dt><dd>{mine.length ? sum('steps').toLocaleString() : '—'}</dd>
              <dt>Jumps</dt><dd>{mine.length ? sum('jumps').toLocaleString() : '—'}</dd>
            </dl>
          </div>
        </div>
      </div>

      <div className="row g-3 mt-0">
        <div className={a.injury_consent && a.injuries.length ? 'col-lg-8' : 'col-12'}>
          <div className="sa-card p-3 h-100">
            <div className="d-flex justify-content-between align-items-baseline mb-2">
              <div className="sa-card-title">Recent sessions</div>
              <span className="sa-card-sub">last {Math.min(5, mine.length)} of {mine.length}</span>
            </div>
            {mine.length === 0 ? (
              <div className="text-muted small">No recorded sessions yet.</div>
            ) : (
              <div className="table-responsive">
                <table className="table sa-table sa-nowrap mb-0">
                  <thead><tr><th>Date</th><th>Session</th><th>Duration</th><th>Load</th><th>RPE</th><th>HR avg / max</th><th>Distance</th><th>Jumps</th></tr></thead>
                  <tbody>
                    {mine.slice(0, 5).map((m) => (
                      <tr key={m.id}>
                        <td>{longDay(m.completed_at || m.created_at)}</td>
                        <td>{m.session_title || 'Session'}</td>
                        <td>{minsOf(m.total_seconds)}</td>
                        <td className="fw-semibold">{fmt(m.player_load_au)} AU</td>
                        <td>{m.session_rpe != null ? `${m.session_rpe}/10` : '—'}</td>
                        <td>{m.avg_heart_rate ? `${Math.round(m.avg_heart_rate)}${m.max_heart_rate ? ` / ${Math.round(m.max_heart_rate)}` : ''}` : '—'}</td>
                        <td>{m.meters ? `${Math.round(m.meters)} m` : '—'}</td>
                        <td>{m.jumps ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
        {a.injury_consent && a.injuries.length > 0 && (
          <div className="col-lg-4">
            <div className="sa-card p-3 h-100">
              <div className="sa-card-title mb-2">Injuries</div>
              {a.injuries.map((i) => (
                <div key={i.id} className="sa-drill">
                  <div className="flex-grow-1">
                    <div className="fw-semibold small">{i.injury}{i.body_part ? ` · ${i.body_part}` : ''}</div>
                    <div className="sa-card-sub">{i.injured_on ? longDay(i.injured_on + 'T00:00:00') : 'Date not given'}</div>
                  </div>
                  <Badge color={i.status === 'recovering' ? 'red' : i.status === 'recovered' ? 'green' : 'amber'}>{i.status}</Badge>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * One athlete's details in a window centred on the screen, over a dark backdrop.
 * Closes with ✕, Esc or a click outside. The coach can change the athlete's picture here.
 */
function AthleteModal({ a, d, onClose, onChanged }) {
  const closeRef = useRef(null)
  const photoInput = useRef(null)
  const [photoBusy, setPhotoBusy] = useState(false)
  const [photoMsg, setPhotoMsg] = useState(null)

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    // The page behind doesn't scroll while the window is open
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const back = document.activeElement
    closeRef.current?.focus()
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = overflow
      if (back && typeof back.focus === 'function') back.focus()
    }
  }, [onClose])

  const pickPhoto = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setPhotoBusy(true); setPhotoMsg(null)
    try {
      await changeAthletePhoto(a.id, file)
      setPhotoMsg({ ok: true, text: 'Picture changed. Face checks now use this one.' })
      onChanged?.()
    } catch (err) {
      setPhotoMsg({ ok: false, text: err.message || 'Could not change the picture.' })
    } finally {
      setPhotoBusy(false)
    }
  }

  return (
    <>
      <div className="modal d-block sa-athlete-modal" role="dialog" aria-modal="true" aria-labelledby="athlete-modal-title" tabIndex={-1}
        onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
        <div className="modal-dialog modal-dialog-centered modal-dialog-scrollable modal-xl">
          <div className="modal-content">
            <div className="modal-header gap-3">
              <button type="button" className="sa-photo-edit" onClick={() => photoInput.current?.click()} disabled={photoBusy}
                aria-label={`Change ${a.name}'s profile picture`} title="Change profile picture">
                <span className="sa-avatar sa-avatar-lg">
                  {a.photo ? <img src={a.photo} alt="" className="sa-avatar-img" /> : a.ini}
                </span>
                <span className="sa-photo-edit-badge">
                  {photoBusy ? <span className="spinner-border spinner-border-sm" /> : <i className="bi bi-camera-fill" />}
                </span>
              </button>
              <div className="flex-grow-1" style={{ minWidth: 0 }}>
                <h2 className="modal-title fs-5 fw-bold" id="athlete-modal-title">{a.name}</h2>
                <div className="small text-muted">
                  {[a.username && `@${a.username}`, a.jersey_number != null && a.jersey_number !== '' && `#${a.jersey_number}`, a.team, a.position].filter(Boolean).join(' · ') || 'Athlete'}
                </div>
              </div>
              <button type="button" className="btn btn-sm btn-outline-secondary d-none d-sm-inline-flex align-items-center" onClick={() => photoInput.current?.click()} disabled={photoBusy}>
                <i className="bi bi-image me-1" />{photoBusy ? 'Uploading…' : a.photo ? 'Change photo' : 'Add photo'}
              </button>
              <button ref={closeRef} type="button" className="btn-close ms-1" aria-label="Close" onClick={onClose} />
              <input ref={photoInput} type="file" accept="image/*" className="d-none" onChange={pickPhoto} />
            </div>
            <div className="modal-body">
              {photoMsg ? (
                <div className={`alert ${photoMsg.ok ? 'alert-success' : 'alert-danger'} py-2 small d-flex align-items-center gap-2`} role="status">
                  <i className={`bi ${photoMsg.ok ? 'bi-check-circle-fill' : 'bi-exclamation-triangle-fill'}`} />{photoMsg.text}
                </div>
              ) : (
                <div className="small text-muted mb-2">
                  <i className="bi bi-info-circle me-1" />The profile picture is used for face checks: use a clear, front-facing photo of only this athlete.
                </div>
              )}
              <AthleteDetail a={a} d={d} />
            </div>
          </div>
        </div>
      </div>
      <div className="modal-backdrop show sa-modal-backdrop" />
    </>
  )
}

export function Athletes({ d, teams, onChanged }) {
  const [gender, setGender] = useState('All')
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase().replace(/^#/, '')
  const rows = d.roster
    .filter((a) => gender === 'All' || a.gender === gender)
    .filter((a) => !q || a.name.toLowerCase().includes(q) || (a.username || '').toLowerCase().includes(q) || (a.team || '').toLowerCase().includes(q) || a.jersey_number === q)
  const genders = ['All', ...new Set(d.roster.map((a) => a.gender).filter(Boolean))]
  // The athlete whose details are open in the centred window
  const [openId, setOpenId] = useState(null)
  const openAthlete = d.roster.find((a) => a.id === openId) || null
  const closeAthlete = useCallback(() => setOpenId(null), [])
  return (
    <>
      <PageHeader crumb="Athletes" title="Roster">
        <input className="form-control sa-select" style={{ maxWidth: 220 }} placeholder="Search name, team or #number" value={query} onChange={(e) => setQuery(e.target.value)} />
        <Select value={gender} onChange={setGender} options={genders.map((g) => ({ value: g, label: g === 'All' ? 'Filter: All genders' : g }))} />
      </PageHeader>
      <StatRow items={[
        { label: 'Roster', value: d.roster.length, note: 'registered athletes' },
        { label: 'Recorded sessions', value: d.metrics.length, note: 'all time', noteClass: 'text-sa' },
        { label: 'Active this week', value: d.activeWk, note: '≥1 session' },
        { label: 'Flagged', value: d.flagged.length, note: 'high load', noteClass: 'text-danger-sa' },
      ]} />
      <div className="sa-card p-3">
        <div className="table-responsive">
          <table className="table sa-table">
            <thead><tr><th>#</th><th>Athlete</th><th>Team</th><th>Position</th><th>Ht / Wt</th><th>Gender</th><th>Age</th><th>Injuries</th><th>Sessions</th><th>Avg load</th><th>Readiness</th><th aria-label="Details" /></tr></thead>
            <tbody>
              {rows.length === 0 && <Empty cols={12} text="No athletes found." />}
              {rows.map((a) => {
                const open = () => setOpenId(a.id)
                return (
                <tr key={a.id}>
                  <td><JerseyCell athlete={a} roster={d.roster} onSaved={onChanged} /></td>
                  <td>
                    <button type="button" className="sa-linkbtn d-flex align-items-center gap-2 text-start" onClick={open} aria-haspopup="dialog">
                      <Avatar ini={a.ini} src={a.photo} small />
                      <div><span className="fw-semibold">{a.name}</span><div className="small text-muted">{a.username}</div></div>
                    </button>
                  </td>
                  <td><TeamCell athlete={a} teams={teams} onSaved={onChanged} /></td>
                  <td>{a.position || '—'}</td>
                  <td className="text-nowrap">{a.height_cm ? `${a.height_cm} cm` : '—'} / {a.weight_kg ? `${a.weight_kg} kg` : '—'}</td>
                  <td>{a.gender || '—'}</td>
                  <td className={a.age != null && a.age < 18 ? 'text-danger-sa' : ''}>{a.age ?? '—'}</td>
                  <td>
                    {!a.injury_consent
                      ? <span className="text-muted small">Not shared</span>
                      : a.injuries.length === 0
                        ? <span className="text-muted small">None</span>
                        : <span title={injuryText(a.injuries)}><Badge color={a.injuries.some((i) => i.status === 'recovering') ? 'red' : 'amber'}>{a.injuries.length} listed</Badge></span>}
                  </td>
                  <td>{a.totalSessions}</td>
                  <td className="text-warn fw-semibold">{fmt(a.avgLoad)} AU</td>
                  <td>{readinessEl(a.readiness)}</td>
                  <td className="text-end">
                    <button className="sa-expand" aria-haspopup="dialog" aria-label={`Show details for ${a.name}`} onClick={open}>
                      <i className="bi bi-chevron-right" />
                    </button>
                  </td>
                </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>
      {openAthlete && <AthleteModal a={openAthlete} d={d} onClose={closeAthlete} onChanged={onChanged} />}
    </>
  )
}

/* ------------------------------ Sessions ------------------------------ */

/** The session open in the detail view, from the address (#session-12, or #session-12-athlete-34 at that athlete's live screen), or null. */
const sessionIdFromHash = () => (window.location.hash.match(/^#session-(\d+)(?:-athlete-\d+)?$/) || [])[1] || null
const ADD_HASH = '#add-session'
const addingFromHash = () => window.location.hash === ADD_HASH
/** The session being edited, from the address (#edit-session-12), or null. */
const editIdFromHash = () => (window.location.hash.match(/^#edit-session-(\d+)$/) || [])[1] || null

/**
 * Deletes a session with its check-ins and live progress. Athletes' recorded results stay in
 * their history (the database unlinks them from the session). Throws a readable error.
 */
async function deleteSessionRow(id) {
  // Progress rows aren't removed by the database itself; check-ins are, but older databases
  // may lack that rule, so both are cleared first (best effort)
  await supabase.from('tbl_session_progress').delete().eq('session_id', id)
  await supabase.from('tbl_session_attendees').delete().eq('session_id', id)
  const { data, error } = await supabase.from('tbl_sessions').delete().eq('id', id).select('id')
  if (error) throw new Error(error.message || 'Could not delete the session.')
  if (!data?.length) throw new Error('You do not have permission to delete this session.')
}

/** "Delete this session?" with what it removes and keeps. */
function ConfirmDeleteSession({ session, busy, error, onCancel, onConfirm }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !busy) onCancel() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onCancel])
  return (
    <>
      <div className="modal d-block" role="dialog" aria-modal="true" aria-labelledby="del-session-title" tabIndex={-1}>
        <div className="modal-dialog modal-dialog-centered">
          <div className="modal-content">
            <div className="modal-header">
              <h2 className="modal-title fs-5" id="del-session-title">Delete “{session.title}”?</h2>
            </div>
            <div className="modal-body">
              <p className="mb-2">{niceDate(session.date)} · {cleanTime(session.start_time)} – {cleanTime(session.end_time)}</p>
              <p className="mb-2">The session and its check-ins are removed for everyone, and athletes can no longer check in to it. This can’t be undone.</p>
              {session.recorded > 0 && (
                <p className="mb-0 text-muted small">The {session.recorded} recorded result{session.recorded === 1 ? '' : 's'} stay in the athletes’ history and workload, no longer linked to this session.</p>
              )}
              {error && <div className="alert alert-danger small mt-3 mb-0" role="alert">{error}</div>}
            </div>
            <div className="modal-footer">
              <button type="button" className="btn btn-outline-secondary" onClick={onCancel} disabled={busy}>Cancel</button>
              <button type="button" className="btn btn-danger fw-semibold" onClick={onConfirm} disabled={busy} autoFocus>
                {busy ? <><span className="spinner-border spinner-border-sm me-2" />Deleting…</> : 'Delete session'}
              </button>
            </div>
          </div>
        </div>
      </div>
      <div className="modal-backdrop show" />
    </>
  )
}

export function Sessions({ d, user, onChanged }) {
  const months = [...new Set(d.sessionRows.map((s) => s.date?.slice(0, 7)))].filter(Boolean)
  const [month, setMonth] = useState('all')

  // Detail view: its own address, so the browser's Back button returns to the list and a
  // reload keeps the session open
  const [openId, setOpenId] = useState(sessionIdFromHash)
  // The Add session form gets an address the same way (#add-session)
  const [adding, setAdding] = useState(addingFromHash)
  // The Edit form, the same way (#edit-session-12)
  const [editId, setEditId] = useState(editIdFromHash)
  const [created, setCreated] = useState(null)
  // Message after an edit or delete ({ text })
  const [notice, setNotice] = useState(null)
  // Delete confirmation: the session, and its progress
  const [deleting, setDeleting] = useState(null)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteError, setDeleteError] = useState(null)
  const pushed = useRef(false)
  const listScroll = useRef(0)
  useEffect(() => {
    const onPop = () => { setOpenId(sessionIdFromHash()); setAdding(addingFromHash()); setEditId(editIdFromHash()) }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])
  useEffect(() => { if (adding || editId) window.scrollTo({ top: 0, behavior: 'instant' }) }, [adding, editId])
  const openAdd = () => {
    listScroll.current = window.scrollY
    window.history.pushState(null, '', ADD_HASH)
    pushed.current = true
    setCreated(null)
    setAdding(true)
  }
  const closeAdd = () => {
    if (pushed.current) {
      pushed.current = false
      window.history.back() // popstate closes it
    } else {
      window.history.replaceState(null, '', window.location.pathname + window.location.search)
      setAdding(false)
    }
  }
  // Back on the list: where it was scrolled to
  const wasOpen = useRef(!!openId)
  useEffect(() => {
    // 'instant': Bootstrap makes page scrolling smooth, which would animate these jumps.
    // The list is already on the page here, so no need to wait for a frame.
    if (openId) window.scrollTo({ top: 0, behavior: 'instant' })
    else if (wasOpen.current) window.scrollTo({ top: listScroll.current, behavior: 'instant' })
    wasOpen.current = !!openId
  }, [openId])
  const openSession = (id) => {
    listScroll.current = window.scrollY
    window.history.pushState(null, '', `#session-${id}`)
    pushed.current = true
    setOpenId(String(id))
  }
  const closeSession = () => {
    if (pushed.current) {
      pushed.current = false
      window.history.back() // popstate closes it
    } else {
      window.history.replaceState(null, '', window.location.pathname + window.location.search)
      setOpenId(null)
    }
  }

  // Edit: opened from the list or from a session's page (Back returns there)
  const openEdit = (id) => {
    if (!openId) listScroll.current = window.scrollY
    window.history.pushState(null, '', `#edit-session-${id}`)
    pushed.current = true
    setCreated(null)
    setNotice(null)
    setEditId(String(id))
  }
  const closeEdit = () => {
    if (pushed.current) {
      pushed.current = false
      window.history.back() // popstate closes it
    } else {
      window.history.replaceState(null, '', window.location.pathname + window.location.search)
      setEditId(null)
    }
  }

  const askDelete = (s) => { setDeleteError(null); setDeleting(s) }
  const confirmDelete = async () => {
    const s = deleting
    if (!s) return
    setDeleteBusy(true)
    setDeleteError(null)
    try {
      await deleteSessionRow(s.id)
      setDeleting(null)
      setNotice({ text: `“${s.title}” was deleted.` })
      // Back to the list if it was open
      if (openId && String(openId) === String(s.id)) closeSession()
      onChanged?.()
    } catch (err) {
      setDeleteError(err.message || 'Could not delete the session.')
    } finally {
      setDeleteBusy(false)
    }
  }
  const deleteDialog = deleting && (
    <ConfirmDeleteSession session={deleting} busy={deleteBusy} error={deleteError}
      onCancel={() => setDeleting(null)} onConfirm={confirmDelete} />
  )

  if (adding) {
    return (
      <AddSession
        user={user}
        onCancel={closeAdd}
        onCreated={(id, title) => { setCreated({ id, title }); closeAdd(); onChanged?.() }}
      />
    )
  }

  if (editId) {
    const editing = d.sessions.find((s) => String(s.id) === editId)
    if (!editing) {
      return (
        <>
          <button className="sa-back" onClick={closeEdit}><i className="bi bi-arrow-left" />Back</button>
          <div className="sa-card p-5 text-center text-muted">
            <i className="bi bi-calendar-x fs-1 text-sa" />
            <p className="mt-2 mb-0">This session no longer exists or you can’t see it.</p>
          </div>
        </>
      )
    }
    return (
      <AddSession
        key={editId}
        user={user}
        session={editing}
        onCancel={closeEdit}
        onSaved={(id, title) => { setNotice({ text: `Changes to “${title}” were saved.` }); closeEdit(); onChanged?.() }}
      />
    )
  }

  if (openId) {
    const open = d.sessionRows.find((s) => String(s.id) === openId)
    return (
      <>
        {notice && (
          <div className="alert alert-success d-flex justify-content-between align-items-center" role="status">
            <span><i className="bi bi-check-circle-fill me-2" />{notice.text}</span>
            <button type="button" className="btn-close" aria-label="Dismiss" onClick={() => setNotice(null)} />
          </div>
        )}
        <SessionDetail d={d} session={open} onBack={closeSession}
          onEdit={open && !sessionEnded(open) ? () => openEdit(open.id) : null}
          onDelete={open ? () => askDelete(open) : null} />
        {deleteDialog}
      </>
    )
  }

  const inMonth = d.sessionRows.filter((s) => month === 'all' || s.date?.startsWith(month))
  // Upcoming first, the next one on top; then the ones that are over, the most recent on top
  // (sessionRows is already most recent first)
  const rows = [
    ...inMonth.filter((s) => !sessionEnded(s)).reverse(),
    ...inMonth.filter((s) => sessionEnded(s)),
  ]
  const monthLabel = (m) => new Date(m + '-01T00:00:00').toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
  const rosterSize = d.roster.length
  const done = rows.filter((s) => s.status === 'Completed')
  const avgAtt = done.length && rosterSize ? Math.round((done.reduce((s, r) => s + r.present, 0) / (done.length * rosterSize)) * 100) : 0
  return (
    <>
      <PageHeader crumb="Sessions" title="Training sessions">
        <Select value={month} onChange={setMonth} options={[{ value: 'all', label: 'All months' }, ...months.map((m) => ({ value: m, label: monthLabel(m) }))]} />
        <button className="btn btn-sa fw-semibold text-nowrap" onClick={openAdd} id="add-session-btn">
          <i className="bi bi-plus-lg me-1" />Add session
        </button>
      </PageHeader>
      {created && (
        <div className="alert alert-success d-flex justify-content-between align-items-center" role="status">
          <span><i className="bi bi-check-circle-fill me-2" />“{created.title}” was created. Athletes will get a notification on their phones.</span>
          <button type="button" className="btn-close" aria-label="Dismiss" onClick={() => setCreated(null)} />
        </div>
      )}
      {notice && (
        <div className="alert alert-success d-flex justify-content-between align-items-center" role="status">
          <span><i className="bi bi-check-circle-fill me-2" />{notice.text}</span>
          <button type="button" className="btn-close" aria-label="Dismiss" onClick={() => setNotice(null)} />
        </div>
      )}
      {deleteDialog}
      <StatRow items={[
        { label: 'This week', value: d.sessionsThisWeek, note: 'sessions' },
        { label: 'Avg attendance', value: `${avgAtt}%`, note: 'recorded athletes / roster', noteClass: 'text-sa' },
        { label: 'Recorded athletes', value: d.metrics.length, note: 'device-sessions' },
        { label: 'Total sessions', value: d.sessions.length, note: 'created by coaches' },
      ]} />
      <div className="sa-card p-3">
        <div className="table-responsive">
          <table className="table sa-table">
            <thead><tr><th>Date</th><th>Session</th><th>Venue</th><th>Time</th><th>Duration</th><th>Attendance</th><th>Status</th><th className="text-end">Actions</th></tr></thead>
            <tbody>
              {rows.length === 0 && <Empty cols={8} text="No sessions yet." />}
              {rows.map((s) => (
                <tr key={s.id} className="sa-row-link" onClick={() => openSession(s.id)}>
                  <td>{niceDate(s.date)}</td>
                  {/* A real button for the keyboard; its click reaches the row */}
                  <td><button className="sa-linkbtn" aria-label={`Open ${s.title}, ${niceDate(s.date)}`}>{s.title}</button></td>
                  <td>{s.venue_name || locationLabel(s.location_type)}</td>
                  <td>{cleanTime(s.start_time)} – {cleanTime(s.end_time)}</td>
                  <td>{s.total_duration_minutes ? `${s.total_duration_minutes} min` : '—'}</td>
                  <td>{s.status === 'Upcoming' ? '—' : `${s.present}/${rosterSize}`}</td>
                  <td><Badge color={statusBadge[s.status]}>{s.status}</Badge></td>
                  {/* Own clicks: they don't open the session */}
                  <td className="text-end text-nowrap" onClick={(e) => e.stopPropagation()}>
                    <div className="d-inline-flex align-items-center gap-1">
                      {sessionEnded(s) ? (
                        <span className="d-inline-block" title="Sessions that are over can’t be edited">
                          <button type="button" className="btn btn-sm btn-outline-secondary sa-row-btn" disabled aria-label={`Edit ${s.title} (over)`}>
                            <i className="bi bi-pencil me-1" />Edit
                          </button>
                        </span>
                      ) : (
                        <button type="button" className="btn btn-sm btn-outline-secondary sa-row-btn" onClick={() => openEdit(s.id)}
                          aria-label={`Edit ${s.title}`}>
                          <i className="bi bi-pencil me-1" />Edit
                        </button>
                      )}
                      <button type="button" className="btn btn-sm btn-outline-danger sa-row-btn" onClick={() => askDelete(s)}
                        aria-label={`Delete ${s.title}`}>
                        <i className="bi bi-trash3 me-1" />Delete
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  )
}

/* ---------------------------- Load & Fatigue ---------------------------- */
const trendEl = (t) =>
  t === 'rising'
    ? <span className="text-danger-sa fw-semibold"><i className="bi bi-caret-up-fill me-1" />rising</span>
    : <span className="text-muted"><i className="bi bi-arrow-right me-1" />steady</span>

export function LoadFatigue({ d }) {
  const bars = d.roster.filter((a) => a.acwr != null)
  const max = Math.max(1.6, ...bars.map((a) => a.acwr))
  return (
    <>
      <PageHeader crumb="Load & Fatigue" title="Load & fatigue" />
      <div className="row g-3 mb-3">
        <div className="col-lg-8">
          <div className="sa-card p-3 h-100">
            <div className="sa-card-title">Athlete ACWR — team view</div>
            <div className="sa-card-sub mb-3">Acute (7-day) vs chronic (28-day) workload ratio</div>
            {bars.length === 0 ? (
              <div className="text-muted text-center py-5">No athlete has 28 days of history yet: ACWR appears once the baseline is complete.</div>
            ) : (
              <div className="sa-bars">
                {bars.map((a) => (
                  <div className="sa-bar-col" key={a.id}>
                    <div className="sa-bar-val">{a.acwr.toFixed(2)}</div>
                    <div className={`sa-bar ${acwrColor(a.acwr)}`} style={{ height: `${(a.acwr / max) * 120}px` }} />
                    <div className="sa-bar-lab">{a.ini}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
        <div className="col-lg-4">
          <div className="sa-card p-3 h-100">
            <div className="sa-card-title">How to read ACWR</div>
            <div className="sa-card-sub mb-3">Guidance for coaching decisions</div>
            <div className="d-flex align-items-center gap-2 mb-2"><Badge color="blue">&lt;0.80</Badge><span>Undertraining — load is below the athlete's usual level.</span></div>
            <div className="d-flex align-items-center gap-2 mb-2"><Badge color="green">0.80–1.30</Badge><span>Optimal — load is in the target range.</span></div>
            <div className="d-flex align-items-center gap-2 mb-2"><Badge color="amber">1.31–1.50</Badge><span>Elevated — monitor closely.</span></div>
            <div className="d-flex align-items-center gap-2 mb-3"><Badge color="red">&gt;1.50</Badge><span>High load — reduce load.</span></div>
            <div className="sa-card-sub mb-2"><b>Fatigue estimate (0–100)</b> combines training load (ACWR), drops in movement intensity and accelerations, heart-rate trends and rest days, each compared with the athlete's own usual level. ≥60 = recovery may be needed.</div>
            <div className="sa-foot">ACWR and fatigue values are coaching decision-support estimates, not medical assessments.</div>
          </div>
        </div>
      </div>
      <div className="sa-card p-3">
        <div className="table-responsive">
          <table className="table sa-table">
            <thead><tr><th>Athlete</th><th>Acute (7d)</th><th>Chronic (28d avg/wk)</th><th>ACWR</th><th>Trend</th><th>Readiness</th><th>Fatigue</th><th>Training recommendation</th></tr></thead>
            <tbody>
              {d.roster.length === 0 && <Empty cols={8} text="No athletes registered yet." />}
              {d.roster.map((a) => (
                <tr key={a.id}>
                  <td><div className="d-flex align-items-center gap-2"><Avatar ini={a.ini} src={a.photo} small />{a.short}</div></td>
                  <td>{fmt(a.acute)} AU</td>
                  <td>{fmt(a.chronic)} AU</td>
                  <td className="fw-semibold">{fmt(a.acwr, 2)}</td>
                  <td>{trendEl(a.trend)}</td>
                  <td>{readinessEl(a.readiness)}</td>
                  <td>{fatigueEl(a.fatigue)}</td>
                  <td className="small">{a.focus}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  )
}

/* ------------------------------ Attendance ------------------------------ */
export function Attendance({ d }) {
  const list = d.sessionRows
  const [sel, setSel] = useState('')
  const session = list.find((s) => String(s.id) === sel) || list.find((s) => s.recorded > 0) || list[0]
  const recs = session ? metricsForSession(session, d.metrics) : []
  const byId = Object.fromEntries(d.roster.map((a) => [a.id, a]))
  const present = new Set(recs.map((r) => r.athlete_id)).size
  const avgHr = recs.length ? Math.round(recs.reduce((s, r) => s + (r.avg_heart_rate || 0), 0) / recs.length) : null
  return (
    <>
      <PageHeader crumb="Attendance" title="Attendance">
        {session && (
          <Select
            value={String(session.id)}
            onChange={setSel}
            options={list.map((s) => ({ value: String(s.id), label: `${niceDate(s.date)} — ${s.title}` }))}
          />
        )}
      </PageHeader>
      <StatRow items={[
        { label: 'Present', value: `${present}/${d.roster.length}`, note: d.roster.length ? `${Math.round((present / d.roster.length) * 100)}%` : '—', noteClass: 'text-sa' },
        { label: 'Watch recordings', value: recs.length, note: 'device data synced' },
        { label: 'Absent', value: Math.max(0, d.roster.length - present), note: 'no recording' },
        { label: 'Avg heart rate', value: avgHr ?? '—', note: 'bpm' },
      ]} />
      <div className="sa-card p-3">
        <div className="table-responsive">
          <table className="table sa-table">
            <thead><tr><th>Athlete</th><th>Recorded at</th><th>Device</th><th>Duration</th><th>Avg HR</th><th>Load (AU)</th><th>Status</th></tr></thead>
            <tbody>
              {!session && <Empty cols={7} text="No sessions yet." />}
              {session && recs.length === 0 && <Empty cols={7} text="No athlete recordings for this session." />}
              {recs.map((r) => {
                const a = byId[r.athlete_id]
                return (
                  <tr key={r.id}>
                    <td><div className="d-flex align-items-center gap-2"><Avatar ini={a?.ini || '?'} src={a?.photo} small />{a?.short || `Athlete #${r.athlete_id}`}</div></td>
                    <td>{timeOf(r.completed_at || r.created_at)}</td>
                    <td><Badge color="teal">{r.watch_name || 'Device'}</Badge></td>
                    <td>{r.total_seconds != null ? `${Math.floor(r.total_seconds / 60)}m ${r.total_seconds % 60}s` : '—'}</td>
                    <td>{r.avg_heart_rate ?? '—'}</td>
                    <td>{fmt(r.player_load_au)}</td>
                    <td><Badge color="green">Present</Badge></td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        <div className="sa-foot mt-2">Attendance is inferred from smartwatch session recordings synced to Supabase.</div>
      </div>
    </>
  )
}

/* ------------------------------ Placeholder ------------------------------ */
export function Placeholder({ title, icon }) {
  return (
    <>
      <PageHeader crumb={title} title={title} />
      <div className="sa-card p-5 text-center text-muted">
        <i className={`bi ${icon} fs-1 text-sa`} />
        <p className="mt-2 mb-0">{title} will be available in a future release.</p>
      </div>
    </>
  )
}
