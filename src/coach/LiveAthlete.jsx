import { Avatar, Badge } from './ui'
import { CATEGORY_CONFIG, DRILL_CATEGORIES, drillCountsCones, drillHasSetsReps, drillSetsByHand, drillTargetTotal, normalizeCategory } from './drillPlan'
import { ago, clockOf, isStale, liveSeconds, presenceOf } from './liveData'

/**
 * One athlete's session, live: the same screen the athlete sees on their phone (the current
 * drill, its two main numbers, heart rate and the session totals), built from what their phone
 * uploads with each progress snapshot (tbl_session_progress.live_detail).
 * Ported from the mobile app (Mobile/components/LiveSessionView.tsx and
 * app/coach/live-athlete.tsx): keep them in sync.
 */

/** The clocks keep running between uploads (every ~3-10 s), for at most this long. */
const MAX_EXTRAPOLATE_S = 30

/* ------------------------------ Same constants as the mobile app ------------------------------ */

/** Mobile constants/regimes.ts METRIC_DEFINITIONS (icons as Bootstrap icons). */
const METRICS = {
  heartRate: { label: 'HR', icon: 'bi-heart-pulse', color: '#E53935', bg: '#FFEBEE', unit: 'BPM' },
  steps: { label: 'STEPS', icon: 'bi-person-walking', color: '#2E7D32', bg: '#E8F5E9', unit: 'steps' },
  distance: { label: 'DISTANCE', icon: 'bi-geo-alt', color: '#0284C7', bg: '#E0F2FE', unit: 'm' },
  jumps: { label: 'JUMPS', icon: 'bi-arrows-vertical', color: '#8E24AA', bg: '#F3E5F5', unit: 'jumps' },
  reps: { label: 'REPS', icon: 'bi-123', color: '#C2410C', bg: '#FFEDD5', unit: 'reps' },
  playerLoad: { label: 'LOAD', icon: 'bi-lightning-charge-fill', color: '#F59E0B', bg: '#FEF3C7', unit: 'AU' },
  speed: { label: 'PACE', icon: 'bi-speedometer2', color: '#2563EB', bg: '#EFF6FF', unit: 'km/h' },
  recovery: { label: 'HRR DROP', icon: 'bi-arrow-down-circle', color: '#00838F', bg: '#E0F7FA', unit: 'BPM drop' },
}

/** Mobile REGIME_DEFAULT_METRICS. */
const DEFAULT_METRICS = {
  'Warm-up': ['steps', 'heartRate'],
  Running: ['distance', 'speed', 'heartRate'],
  Strength: ['reps', 'heartRate', 'playerLoad'],
  Plyometrics: ['jumps', 'heartRate', 'playerLoad'],
  'Cool-down': ['recovery', 'heartRate'],
}

/** Mobile REGIME_GUIDES: the drill type's title and what the athlete is told to do. */
const GUIDES = {
  'Warm-up': { title: 'Warm-up', guidance: 'Raise your heart rate gradually into Zone 1–2 (100–135 BPM) with a steady step rhythm.' },
  Running: { title: 'Running', guidance: 'Swing your watch arm naturally so every step is counted. Hold the pace the drill asks for.' },
  Strength: { title: 'Strength', guidance: 'Use full, even reps at a steady rhythm so the watch can count each one.' },
  Plyometrics: {
    title: 'Plyometrics',
    guidance: 'Every jump must be a real one: hops and bounds rebound straight off the ground, standing jumps are all-out, box and depth jumps use a real box. Jumps count in sets of 3 or more, once your heart rate rises.',
  },
  'Cool-down': { title: 'Cool-down & Recovery', guidance: 'Let your heart rate come down. Aim for a drop of more than 20 BPM within 2 minutes.' },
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

function formatTarget(d) {
  if (drillTargetTotal(d) == null) return null
  const rest = Number(d.restSeconds)
  return `${d.sets} × ${d.reps}${rest > 0 ? ` · ${rest}s rest` : ''}`
}

export function formatMeters(m) {
  const v = Number(m) || 0
  if (v >= 1000) return `${(v / 1000).toFixed(2)} km`
  if (v < 10) return `${v.toFixed(1)} m`
  return `${Math.round(v)} m`
}

export function heartRateZone(bpm) {
  if (bpm <= 0) return { label: 'Resting', color: '#9E9E9E', zone: 0 }
  if (bpm < 100) return { label: 'Warm-up', color: '#4CAF50', zone: 1 }
  if (bpm < 135) return { label: 'Fat Burn', color: '#00BCD4', zone: 2 }
  if (bpm < 160) return { label: 'Aerobic', color: '#FF9800', zone: 3 }
  if (bpm < 175) return { label: 'Anaerobic', color: '#E91E63', zone: 4 }
  return { label: 'Maximum', color: '#F44336', zone: 5 }
}

/* ------------------------------ Data ------------------------------ */

const EMPTY_DRILL = { steps: 0, meters: 0, jumps: 0, reps: 0, playerLoadAU: 0, avgHeartRate: 0, peakHeartRate: 0, hrRecoveryDrop: 0 }

/** Is this athlete's session worth a live view: training, or finished in the last 30 minutes. */
export const showsLive = (p, now) =>
  p?.status === 'in_progress' || (p?.status === 'completed' && now - new Date(p.synced_at || 0).getTime() < 30 * 60_000)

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
    elapsedSeconds: liveSeconds(p, now),
    heartRate: p.status === 'in_progress' ? Number(p.live_heart_rate) || 0 : 0,
    onWrist: p.live_on_wrist !== false,
    paused: !!p.live_paused,
    playerLoadAU: Math.round((Number(p.player_load_au) || 0) * 10) / 10,
    jumpsRejected: Number(p.jumps_rejected) || 0,
  }
}

/* ------------------------------ The view ------------------------------ */

/** The athlete's live screen (watch-only: the athlete's own buttons are left out). */
export function LiveSessionView({ data }) {
  const currentDrill = data.drills[data.drillIndex] ?? null
  const category = normalizeCategory(currentDrill?.category)
  const cfg = CATEGORY_CONFIG[category]
  const guide = GUIDES[category]
  const metrics = targetMetricsOf(currentDrill)
  const tracksJumps = metrics.includes('jumps')
  const minutes = Number(currentDrill?.durationMinutes) || 0
  const drillProgress = Math.min(1, data.drillSeconds / ((minutes || 10) * 60))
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

  // The drill's two main numbers: its own reading, and its load
  const metric1 = metrics.find((m) => !['heartRate', 'playerLoad', 'recovery'].includes(m)) || (metrics.includes('recovery') ? 'recovery' : 'steps')
  const metric2 = 'playerLoad'

  const hero = (key) => {
    const def = METRICS[key] || METRICS.heartRate
    let value = ''
    let sub = ''
    let subIcon = 'bi-info-circle'
    switch (key) {
      case 'heartRate':
        if (data.hrSensorOff) { value = '--'; sub = 'Heart rate is off on the watch'; subIcon = 'bi-heartbreak' }
        else if (!hrKnown) { value = '--'; sub = data.onWrist ? 'Acquiring pulse…' : 'Off wrist'; subIcon = 'bi-heartbreak' }
        else { value = `${data.heartRate}`; sub = `${zone.label} · Peak ${drill.peakHeartRate > 0 ? drill.peakHeartRate : data.heartRate} bpm`; subIcon = 'bi-heart-pulse' }
        break
      case 'steps':
        value = Number(drill.steps).toLocaleString()
        sub = `${spm} spm · Total ${Number(data.totals.steps).toLocaleString()}`
        subIcon = 'bi-speedometer2'
        break
      case 'distance':
        value = formatMeters(drill.meters)
        sub = `${speedKmh} km/h · Total ${formatMeters(data.totals.meters)}`
        subIcon = 'bi-person-walking'
        break
      case 'jumps':
      case 'reps': {
        const n = key === 'jumps' ? drill.jumps : drill.reps
        if (plan) {
          // This set's count against the reps per set
          const allDone = data.setsDone >= plan.sets
          const inSet = allDone ? plan.reps : Math.max(0, n - (data.setBase < 0 ? n : data.setBase))
          value = `${Math.min(inSet, plan.reps)} / ${plan.reps}`
          sub = allDone ? `All ${plan.sets} sets done · ${n} in this drill` : `Set ${data.setsDone + 1} of ${plan.sets} · ${n} in this drill`
        } else {
          const total = drillTargetTotal(currentDrill)
          value = total == null ? `${n}` : `${n} / ${total}`
          const target = formatTarget(currentDrill)
          sub = target
            ? `Target ${target} · ${Math.min(100, Math.round((n / total) * 100))}% done`
            : `Total ${key === 'jumps' ? data.totals.jumps : data.totals.reps}`
        }
        subIcon = key === 'jumps' ? 'bi-arrows-vertical' : 'bi-123'
        break
      }
      case 'playerLoad':
        value = `${drill.playerLoadAU}`
        sub = `This drill · Total ${data.playerLoadAU} AU`
        subIcon = 'bi-lightning-charge'
        break
      case 'speed':
        value = `${speedKmh} km/h`
        sub = `${spm} spm`
        subIcon = 'bi-speedometer2'
        break
      case 'recovery':
        if (!hrKnown) { value = '--'; sub = 'Waiting for a pulse reading'; subIcon = 'bi-heartbreak' }
        else { value = `-${drill.hrRecoveryDrop} bpm`; sub = `Peak ${drill.peakHeartRate > 0 ? drill.peakHeartRate : data.heartRate} → ${data.heartRate} bpm`; subIcon = 'bi-arrow-down-circle' }
        break
      default:
    }
    return (
      <div key={key} className="sa-lv-hero" style={{ borderColor: `${def.color}40` }}>
        <div className="d-flex align-items-center gap-2">
          <span className="sa-lv-hero-icon" style={{ background: def.bg, color: def.color }}><i className={`bi ${def.icon}`} /></span>
          <span className="sa-lv-hero-label" style={{ color: def.color }}>{def.label}</span>
        </div>
        <div className="my-2">
          <div className="sa-lv-hero-value">{value}</div>
          <div className="sa-card-sub">{def.unit}</div>
        </div>
        <div className="sa-lv-hero-sub"><i className={`bi ${subIcon}`} /><span>{sub}</span></div>
      </div>
    )
  }

  // Sets the watch can't count (runs, shuttles…) and cones: shown in the drill card
  const setRow = (() => {
    if (!plan || !currentDrill) return null
    const byHand = drillSetsByHand(category, currentDrill.name)
    const cones = !byHand && drillCountsCones(currentDrill.name)
    if (!byHand && !cones) return null
    const allDone = data.setsDone >= plan.sets
    const n = byHand ? data.setTaps * plan.reps : countsJumps(category) ? drill.jumps : drill.reps
    const inSet = allDone ? plan.reps : Math.max(0, n - (data.setBase < 0 ? n : data.setBase))
    return (
      <div className="sa-lv-setrow">
        {allDone
          ? `All ${plan.sets} sets done`
          : cones
            ? `Set ${data.setsDone + 1} of ${plan.sets} · ${Math.min(inSet, plan.reps)} / ${plan.reps} cones`
            : `Set ${data.setsDone + 1} of ${plan.sets} · ${plan.reps} reps`}
      </div>
    )
  })()

  return (
    <div className="sa-lv">
      {/* Current drill: what to do and its time */}
      <div className="sa-lv-drill" style={{ background: cfg.bg, borderColor: `${cfg.color}55` }}>
        <div className="d-flex align-items-center gap-3">
          <span className="sa-lv-drill-icon" style={{ color: cfg.color }}><i className={`bi ${cfg.icon}`} /></span>
          <div style={{ minWidth: 0 }}>
            <div className="sa-lv-drill-kicker" style={{ color: cfg.color }}>
              {category.toUpperCase()} · DRILL {data.drillIndex + 1} OF {Math.max(1, data.drills.length)}
            </div>
            <div className="sa-lv-drill-name">{currentDrill?.name || guide.title}</div>
          </div>
        </div>
        <div className="sa-lv-drill-guide">{guide.guidance}</div>
        <div className="d-flex align-items-baseline justify-content-between mt-1">
          <div className="sa-lv-drill-time">
            {clockOf(data.drillSeconds)}
            {minutes > 0 && <span> / {minutes} min</span>}
          </div>
          {tracksJumps && data.jumpsRejected > 0 && <span className="sa-lv-rejected">{data.jumpsRejected} not counted</span>}
        </div>
        {minutes > 0 && (
          <div className="sa-lv-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(drillProgress * 100)}>
            <span style={{ width: `${drillProgress * 100}%`, background: cfg.color }} />
          </div>
        )}
        {setRow}
      </div>

      {/* The drill's two main numbers */}
      <div className="sa-lv-heroes">
        {hero(metric1)}
        {hero(metric2)}
      </div>

      {/* Heart rate */}
      <div className="sa-lv-strip">
        <div className="d-flex align-items-center gap-2">
          <i className={`bi bi-heart-pulse-fill sa-lv-heart ${data.paused || !hrKnown ? '' : 'beat'}`} aria-hidden="true" />
          <span className="sa-lv-hr">{hrKnown ? data.heartRate : '--'}<small> bpm</small></span>
        </div>
        <div className="text-end">
          <div className="sa-lv-zone" style={{ color: hrKnown ? zone.color : '#DC2626' }}>
            {data.hrSensorOff ? 'HR off on watch' : !data.onWrist ? 'Off wrist' : data.heartRate <= 0 ? 'Acquiring…' : `Zone ${zone.zone} · ${zone.label}`}
          </div>
          <div className="sa-card-sub">
            Avg {data.onWrist && drill.avgHeartRate > 0 ? drill.avgHeartRate : '--'} · Peak {data.onWrist && drill.peakHeartRate > 0 ? drill.peakHeartRate : '--'}
          </div>
        </div>
      </div>

      {/* Session totals */}
      <div className="sa-lv-totals">
        {[
          ['Steps', Number(data.totals.steps).toLocaleString()],
          ['Distance', formatMeters(data.totals.meters)],
          ['Jumps', String(data.totals.jumps)],
          ['Load', `${data.playerLoadAU} AU`, '#F59E0B'],
        ].map(([label, value, color]) => (
          <div key={label}>
            <div className="sa-card-sub">{label}</div>
            <div className="sa-lv-total" style={color ? { color } : undefined}>{value}</div>
          </div>
        ))}
      </div>
    </div>
  )
}

/* ------------------------------ One card per athlete ------------------------------ */

/**
 * The live sessions of everyone training in a session: one card per athlete, each with their
 * live status and their live screen. `progress`: the session's progress rows (useLiveSessions).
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
        <span className="sa-card-sub">{training} training · each athlete’s phone screen, as it reports</span>
      </div>
      <div className="sa-lv-grid">
        {list.map(({ p, a, name, pres }) => {
          const data = liveViewDataOf(p, drills, now)
          const finished = p.status === 'completed'
          return (
            <section key={p.athlete_id} id={`live-athlete-${p.athlete_id}`} className="sa-lv-card" aria-label={`${name}, live session`}>
              <header className="d-flex align-items-center gap-2 mb-2">
                <Avatar ini={a?.ini || '?'} src={a?.photo} small />
                <div className="flex-grow-1" style={{ minWidth: 0 }}>
                  <div className="d-flex align-items-center gap-2">
                    <span className="fw-semibold text-truncate">{name}</span>
                    <span className="sa-lv-time">{clockOf(data.elapsedSeconds)}</span>
                  </div>
                  <div className="sa-card-sub">{finished ? 'Session finished' : `Updated ${ago(p.synced_at, now)}`}</div>
                </div>
              </header>
              {pres && (
                <div className="mb-2">
                  <Badge color={pres[1]} dot>{pres[0]}</Badge>
                  {pres[2] && <span className="sa-card-sub ms-2">{pres[2]}</span>}
                </div>
              )}
              {!data.detail && !finished && (
                <div className="sa-lv-note">
                  <i className="bi bi-info-circle" />
                  Only time, heart rate and load are coming through. Drill counts need the latest athlete app and supabase_coach_live_view.sql run in Supabase.
                </div>
              )}
              <LiveSessionView data={data} />
            </section>
          )
        })}
      </div>
    </div>
  )
}
