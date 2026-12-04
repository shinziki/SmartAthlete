import { Avatar, Badge } from './ui'
import { DRILL_CATEGORIES, drillCountsCones, drillHasSetsReps, drillSetsByHand, drillTargetTotal, normalizeCategory } from './drillPlan'
import { ago, clockOf, isLiveNow, isStale, liveSeconds, presenceOf } from './liveData'

/**
 * Each athlete's session, live, in the portal's own look (cards, badges, stat tiles): the
 * current drill and its progress, the drill's main reading, load, heart rate and the session
 * totals. The numbers are the ones the athlete sees on their phone, from what it uploads with
 * each progress snapshot (tbl_session_progress.live_detail); the rules for which numbers a
 * drill shows follow the mobile app (Mobile/components/LiveSessionView.tsx): keep them in sync.
 */

/** The clocks keep running between uploads (every ~3-10 s), for at most this long. */
const MAX_EXTRAPOLATE_S = 30

/* ------------------------------ Same rules as the mobile app ------------------------------ */

/** The readings a drill can show (mobile METRIC_DEFINITIONS). */
const METRICS = {
  heartRate: { label: 'Heart rate', icon: 'bi-heart-pulse', unit: 'bpm' },
  steps: { label: 'Steps', icon: 'bi-person-walking', unit: 'steps' },
  distance: { label: 'Distance', icon: 'bi-geo-alt', unit: '' },
  jumps: { label: 'Jumps', icon: 'bi-arrows-vertical', unit: 'jumps' },
  reps: { label: 'Reps', icon: 'bi-123', unit: 'reps' },
  playerLoad: { label: 'Drill load', icon: 'bi-lightning-charge', unit: 'AU' },
  speed: { label: 'Pace', icon: 'bi-speedometer2', unit: 'km/h' },
  recovery: { label: 'HR recovery', icon: 'bi-arrow-down-circle', unit: 'bpm drop' },
}

/** Mobile REGIME_DEFAULT_METRICS. */
const DEFAULT_METRICS = {
  'Warm-up': ['steps', 'heartRate'],
  Running: ['distance', 'speed', 'heartRate'],
  Strength: ['reps', 'heartRate', 'playerLoad'],
  Plyometrics: ['jumps', 'heartRate', 'playerLoad'],
  'Cool-down': ['recovery', 'heartRate'],
}

/** The drill's readings: its own, else its type's defaults (mobile getDrillTargetMetrics). */
function targetMetricsOf(drill) {
  if (!drill) return ['heartRate', 'steps', 'distance', 'playerLoad']
  if (DRILL_CATEGORIES.includes(drill.category) && Array.isArray(drill.targetMetrics) && drill.targetMetrics.length) {
    return drill.targetMetrics
  }
  return DEFAULT_METRICS[normalizeCategory(drill.category)]
}

/** `sets` sets of `reps` each, or null (mobile drillSetPlan). */
function setPlanOf(drill, category) {
  if (!drill || !drillHasSetsReps(category)) return null
  const sets = Math.round(Number(drill.sets))
  const reps = Math.round(Number(drill.reps))
  return Number.isFinite(sets) && Number.isFinite(reps) && sets > 0 && reps > 0 ? { sets, reps } : null
}

const countsJumps = (category) => category === 'Plyometrics'

export function formatMeters(m) {
  const v = Number(m) || 0
  if (v >= 1000) return `${(v / 1000).toFixed(2)} km`
  if (v < 10) return `${v.toFixed(1)} m`
  return `${Math.round(v)} m`
}

/** Heart-rate zone (same bands as the mobile app), with the portal's badge color. */
export function heartRateZone(bpm) {
  if (bpm <= 0) return { label: 'Resting', badge: 'gray', zone: 0 }
  if (bpm < 100) return { label: 'Warm-up', badge: 'green', zone: 1 }
  if (bpm < 135) return { label: 'Fat burn', badge: 'teal', zone: 2 }
  if (bpm < 160) return { label: 'Aerobic', badge: 'amber', zone: 3 }
  if (bpm < 175) return { label: 'Anaerobic', badge: 'red', zone: 4 }
  return { label: 'Maximum', badge: 'red', zone: 5 }
}

/* ------------------------------ Data ------------------------------ */

const EMPTY_DRILL = { steps: 0, meters: 0, jumps: 0, reps: 0, playerLoadAU: 0, avgHeartRate: 0, peakHeartRate: 0, hrRecoveryDrop: 0 }

/** Does this athlete get a live view: only while training right now (see isLiveNow). */
export const showsLive = (p, now) => isLiveNow(p, now)

/** What the view shows, from an athlete's progress row (mobile live-athlete.tsx). */
export function liveViewDataOf(p, drills, now) {
  const detail = p.live_detail && typeof p.live_detail === 'object' ? p.live_detail : null
  const running = p.status === 'in_progress' && !isStale(p, now) && !p.live_paused
  const at = p.recorded_at ? new Date(p.recorded_at).getTime() : new Date(p.synced_at || 0).getTime()
  // Seconds since the snapshot was taken: the clocks run on while the athlete is training
  const age = running ? Math.min(MAX_EXTRAPOLATE_S, Math.max(0, (now - at) / 1000)) : 0
  const completed = Number(p.drills_completed) || 0
  return {
    detail: !!detail,
    drills,
    drillIndex: detail?.drillIndex ?? Math.max(0, Math.min(completed, Math.max(0, drills.length - 1))),
    drillSeconds: (Number(detail?.drillSeconds) || 0) + age,
    drill: { ...EMPTY_DRILL, ...(detail?.drill || {}) },
    totals: { steps: 0, meters: 0, jumps: 0, reps: 0, ...(detail?.totals || {}) },
    speedKmh: detail?.speedKmh ?? null,
    cadenceSpm: detail?.cadenceSpm ?? null,
    setsDone: Number(detail?.setsDone) || 0,
    setBase: Number(detail?.setBase) || 0,
    setTaps: Number(detail?.setTaps) || 0,
    hrSensorOff: !!detail?.hrSensorOff,
    moving: !!detail?.moving,
    elapsedSeconds: liveSeconds(p, now),
    heartRate: p.status === 'in_progress' ? Number(p.live_heart_rate) || 0 : 0,
    onWrist: p.live_on_wrist !== false,
    paused: !!p.live_paused,
    // Training right now, watch on the wrist: the heart and icons animate (like the phone)
    live: running && p.live_on_wrist !== false,
    playerLoadAU: Math.round((Number(p.player_load_au) || 0) * 10) / 10,
    jumpsRejected: Number(p.jumps_rejected) || 0,
  }
}

/* ------------------------------ The view ------------------------------ */

/** A small stat tile, like the portal's stat cards. */
function Tile({ icon, label, value, note, noteClass = '', iconClass = '', beatMs }) {
  return (
    <div className="sa-lv-tile">
      <div className="sa-stat-label">
        <i className={`bi ${icon} me-1 sa-lv-icon ${iconClass}`} style={beatMs ? { '--sa-beat': `${beatMs}ms` } : undefined} aria-hidden="true" />
        {label}
      </div>
      <div className="sa-lv-tile-value">{value}</div>
      <div className={`sa-stat-note text-truncate ${noteClass}`} title={typeof note === 'string' ? note : undefined}>{note || ' '}</div>
    </div>
  )
}

/** One athlete's live numbers: current drill, its readings, heart rate and session totals. */
export function LiveSessionView({ data }) {
  const currentDrill = data.drills[data.drillIndex] ?? null
  const category = normalizeCategory(currentDrill?.category)
  const metrics = targetMetricsOf(currentDrill)
  const tracksJumps = metrics.includes('jumps')
  const minutes = Number(currentDrill?.durationMinutes) || 0
  const pct = Math.round(Math.min(1, data.drillSeconds / ((minutes || 10) * 60)) * 100)
  const zone = heartRateZone(data.heartRate)
  const hrKnown = data.onWrist && data.heartRate > 0
  const drill = data.drill
  const plan = setPlanOf(currentDrill, category)

  const speedKmh = data.speedKmh != null
    ? Number(data.speedKmh).toFixed(1)
    : data.elapsedSeconds > 0 ? ((data.totals.meters / data.elapsedSeconds) * 3.6).toFixed(1) : '0.0'
  const spm = data.cadenceSpm != null
    ? Math.round(data.cadenceSpm)
    : data.elapsedSeconds > 5 ? Math.round((data.totals.steps / data.elapsedSeconds) * 60) : 0

  // The drill's own reading (as on the athlete's screen)
  const main = metrics.find((m) => !['heartRate', 'playerLoad', 'recovery'].includes(m)) || (metrics.includes('recovery') ? 'recovery' : 'steps')
  const reading = (() => {
    switch (main) {
      case 'steps':
        return { value: Number(drill.steps).toLocaleString(), note: `${spm} spm · total ${Number(data.totals.steps).toLocaleString()}` }
      case 'distance':
        return { value: formatMeters(drill.meters), note: `${speedKmh} km/h · total ${formatMeters(data.totals.meters)}` }
      case 'speed':
        return { value: `${speedKmh} km/h`, note: `${spm} spm` }
      case 'recovery':
        return hrKnown
          ? { value: `−${drill.hrRecoveryDrop}`, note: `peak ${drill.peakHeartRate || data.heartRate} → ${data.heartRate} bpm` }
          : { value: '—', note: 'waiting for a pulse reading' }
      case 'jumps':
      case 'reps': {
        const n = main === 'jumps' ? drill.jumps : drill.reps
        if (plan) {
          const allDone = data.setsDone >= plan.sets
          const inSet = allDone ? plan.reps : Math.max(0, n - (data.setBase < 0 ? n : data.setBase))
          return {
            value: `${Math.min(inSet, plan.reps)} / ${plan.reps}`,
            note: allDone ? `all ${plan.sets} sets done · ${n} in drill` : `set ${data.setsDone + 1} of ${plan.sets} · ${n} in drill`,
          }
        }
        const total = drillTargetTotal(currentDrill)
        return {
          value: total == null ? `${n}` : `${n} / ${total}`,
          note: total == null ? `total ${main === 'jumps' ? data.totals.jumps : data.totals.reps}` : `${Math.min(100, Math.round((n / total) * 100))}% of target`,
        }
      }
      default:
        return { value: '—', note: '' }
    }
  })()

  // Sets the watch can't count (runs, shuttles…) and cones
  const setText = (() => {
    if (!plan || !currentDrill) return null
    const byHand = drillSetsByHand(category, currentDrill.name)
    const cones = !byHand && drillCountsCones(currentDrill.name)
    if (!byHand && !cones) return null
    if (data.setsDone >= plan.sets) return `All ${plan.sets} sets done`
    const n = byHand ? data.setTaps * plan.reps : countsJumps(category) ? drill.jumps : drill.reps
    const inSet = Math.max(0, n - (data.setBase < 0 ? n : data.setBase))
    return cones
      ? `Set ${data.setsDone + 1} of ${plan.sets} · ${Math.min(inSet, plan.reps)} / ${plan.reps} cones`
      : `Set ${data.setsDone + 1} of ${plan.sets} · ${plan.reps} reps (athlete taps “Set done”)`
  })()

  // Animated while live (as on the athlete's phone): the heart beats at the measured rate,
  // the other icons breathe
  const anim = data.live ? 'sa-lv-breathe' : ''
  const beatMs = data.live ? Math.round(60000 / Math.min(200, Math.max(40, hrKnown ? data.heartRate : 67))) : undefined
  const nextDrill = data.drills[data.drillIndex + 1] ?? null

  const hrNote = data.hrSensorOff ? 'heart rate off on the watch' : !data.onWrist ? 'watch off wrist' : data.heartRate <= 0 ? 'acquiring…' : `avg ${drill.avgHeartRate || '—'} · peak ${drill.peakHeartRate || '—'}`

  return (
    <>
      {/* Current drill */}
      <div className="sa-drill border-0 pt-0">
        <span className="sa-drill-num">{data.drillIndex + 1}/{Math.max(1, data.drills.length)}</span>
        <div className="flex-grow-1" style={{ minWidth: 0 }}>
          <div className="d-flex flex-wrap align-items-center gap-2">
            <span className="fw-semibold">{currentDrill?.name || 'Drill'}</span>
            <Badge color="gray">{category}</Badge>
            {plan && <span className="sa-card-sub">{plan.sets} × {plan.reps}</span>}
          </div>
          <div className="d-flex justify-content-between sa-card-sub mt-1">
            <span style={{ fontVariantNumeric: 'tabular-nums' }}>{clockOf(data.drillSeconds)}{minutes ? ` of ${minutes} min` : ''}</span>
            {tracksJumps && data.jumpsRejected > 0 && <span className="text-warn fw-semibold">{data.jumpsRejected} jumps not counted</span>}
          </div>
          {minutes > 0 && (
            <div className="progress sa-lv-progress mt-1" role="progressbar" aria-label="Drill time" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
              <div className="progress-bar" style={{ width: `${pct}%` }} />
            </div>
          )}
          {setText && <div className="sa-card-sub mt-1">{setText}</div>}
          {/* What comes after this drill (mobile LiveSessionView "Up next") */}
          <div className="sa-lv-next mt-2">
            <span className="sa-lv-next-label">{nextDrill ? 'Up next' : 'Last drill'}</span>
            {nextDrill ? (
              <>
                <span className="fw-semibold text-truncate">{nextDrill.name || normalizeCategory(nextDrill.category)}</span>
                <span className="sa-card-sub ms-auto text-nowrap">
                  {normalizeCategory(nextDrill.category)}
                  {Number(nextDrill.durationMinutes) > 0 ? ` · ${nextDrill.durationMinutes} min` : ''}
                </span>
              </>
            ) : (
              <span className="sa-card-sub text-truncate">The session ends after this one</span>
            )}
          </div>
        </div>
      </div>

      {/* The drill's reading, its load, heart rate */}
      <div className="row g-2 mt-1">
        <div className="col-4">
          <Tile icon={METRICS[main].icon} label={METRICS[main].label} value={reading.value} note={reading.note} iconClass={anim} />
        </div>
        <div className="col-4">
          <Tile icon={METRICS.playerLoad.icon} label="Drill load" value={`${drill.playerLoadAU}`} note={`AU · session ${data.playerLoadAU} AU`} iconClass={anim} />
        </div>
        <div className="col-4">
          <Tile
            icon="bi-heart-pulse"
            iconClass={data.live ? 'sa-lv-heartbeat' : ''}
            beatMs={beatMs}
            label="Heart rate"
            value={hrKnown && !data.hrSensorOff ? data.heartRate : '—'}
            note={hrNote}
            noteClass={!data.onWrist || data.hrSensorOff ? 'text-danger-sa' : ''}
          />
        </div>
      </div>

      {/* Session totals */}
      <div className="sa-lv-totals mt-2">
        <span className="sa-card-sub">Session</span>
        <span><span className="sa-card-sub">Steps</span> <b>{Number(data.totals.steps).toLocaleString()}</b></span>
        <span><span className="sa-card-sub">Distance</span> <b>{formatMeters(data.totals.meters)}</b></span>
        <span><span className="sa-card-sub">Jumps</span> <b>{data.totals.jumps}</b></span>
        {hrKnown && <Badge color={zone.badge}>Zone {zone.zone} · {zone.label}</Badge>}
      </div>
    </>
  )
}

/* ------------------------------ One card per athlete ------------------------------ */

/**
 * The live sessions of everyone training in a session: one card per athlete, each with their
 * live status and live numbers. `progress`: the session's progress rows (useLiveSessions).
 */
export function LiveAthletes({ d, session, progress, attendees, now }) {
  const rows = progress.filter((p) => showsLive(p, now))
  if (rows.length === 0) return null
  const drills = Array.isArray(session.drills) ? session.drills : []
  const byId = Object.fromEntries(d.roster.map((a) => [a.id, a]))
  const attById = Object.fromEntries((attendees || []).map((a) => [a.athlete_id, a]))
  const nameOf = (id) => byId[id]?.name || attById[id]?.athlete_name || `Athlete #${id}`
  const list = rows
    .map((p) => ({ p, a: byId[p.athlete_id], name: nameOf(p.athlete_id), pres: presenceOf(attById[p.athlete_id], p, now) }))
    .sort((x, y) => (x.p.status === 'completed') - (y.p.status === 'completed') || (y.pres?.[3] ? 1 : 0) - (x.pres?.[3] ? 1 : 0) || x.name.localeCompare(y.name))
  const training = rows.filter((p) => p.status === 'in_progress' && !isStale(p, now)).length

  return (
    <div className="sa-card p-3 mb-3">
      <div className="d-flex justify-content-between align-items-baseline mb-2">
        <div className="sa-card-title">
          {training > 0 && <span className="sa-live-dot" aria-hidden="true" />}
          Live sessions
        </div>
        <span className="sa-card-sub">{training} training · updates as each phone reports</span>
      </div>
      <div className="row g-3">
        {list.map(({ p, a, name, pres }) => {
          const data = liveViewDataOf(p, drills, now)
          const finished = p.status === 'completed'
          return (
            <div className="col-lg-6 col-xxl-4" key={p.athlete_id}>
              <section id={`live-athlete-${p.athlete_id}`} className="sa-lv-card h-100" aria-label={`${name}, live session`}>
                <div className="d-flex align-items-center gap-2 mb-2">
                  <Avatar ini={a?.ini || '?'} src={a?.photo} small />
                  <div className="flex-grow-1" style={{ minWidth: 0 }}>
                    <div className="fw-semibold text-truncate">
                      {name}
                      {a?.jersey_number != null && <span className="sa-card-sub ms-1">#{a.jersey_number}</span>}
                    </div>
                    <div className="sa-card-sub">
                      {finished ? 'Session finished' : `Updated ${ago(p.synced_at, now)}`}
                      {pres?.[2] ? ` · ${pres[2]}` : ''}
                    </div>
                  </div>
                  <div className="text-end">
                    <div className="fw-bold" style={{ fontVariantNumeric: 'tabular-nums' }}>{clockOf(data.elapsedSeconds)}</div>
                    {pres && <Badge color={pres[1]} dot>{pres[0]}</Badge>}
                  </div>
                </div>
                {!data.detail && !finished && (
                  <div className="alert alert-secondary small py-2 mb-2">
                    <i className="bi bi-info-circle me-1" />
                    Only time, heart rate and load are coming through. Drill counts need the latest athlete app and supabase_coach_live_view.sql run in Supabase.
                  </div>
                )}
                <LiveSessionView data={data} />
              </section>
            </div>
          )
        })}
      </div>
    </div>
  )
}
