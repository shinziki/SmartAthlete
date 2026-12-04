import { useEffect, useMemo, useRef, useState } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { supabase } from '../supabaseClient'
import { getActiveTeamId } from './coachTeams'
import { maskName } from '../privacy'
import { PageHeader } from './ui'
import { clockMinutes } from './useCoachData'
import {
  CATEGORY_CONFIG, DRILL_CATEGORIES, SENSORS, TRACKS, WORKOUT_SUGGESTIONS, normalizeCategory,
  drillCountUnit, drillHasSetsReps, drillSetsByHand, drillTargetTotal, drillWorkoutNames, restAfterDrill, searchWorkouts,
} from './drillPlan'

/**
 * Add session: the web version of the mobile app's coach "Add session" screen
 * (Mobile/app/coach/add-session.tsx). It writes the same tbl_sessions row, so the
 * athletes' phones and watches treat it exactly like a session made on the phone
 * (the database sends the "new session" push: supabase_push_notifications.sql).
 */

// Ormoc City, Leyte: where the map starts when the browser can't give a location
const DEFAULT_COORDS = { latitude: 11.0044, longitude: 124.6075 }
const DEFAULT_TARGET = { sets: 3, reps: 10, restSeconds: 60 }
const NOMINATIM = 'https://nominatim.openstreetmap.org'

// ─── Helpers ──────────────────────────────────────────────────

const pad = (n) => String(n).padStart(2, '0')
const todayInput = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` }

/** "16:05" (time input) → minutes after midnight, or null. */
const toMinutes = (hhmm) => {
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm || '')
  return m ? Number(m[1]) * 60 + Number(m[2]) : null
}
/** Minutes after midnight → "4:05 PM", the format the apps store (plain space). */
const toDbTime = (mins) => {
  if (mins == null) return 'TBD'
  const h = Math.floor(mins / 60) % 24
  return `${h % 12 || 12}:${pad(mins % 60)} ${h < 12 ? 'AM' : 'PM'}`
}
const maskFullName = (v) => (v ?? '').trim().split(/\s+/).filter(Boolean).map(maskName).join(' ')
const newId = () => `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`

async function geocodePlace(query) {
  const q = query.trim()
  if (q.length < 3) return null
  try {
    const res = await fetch(`${NOMINATIM}/search?format=jsonv2&limit=1&q=${encodeURIComponent(q)}`, { headers: { 'Accept-Language': 'en' } })
    const hit = res.ok ? (await res.json())[0] : null
    const latitude = parseFloat(hit?.lat), longitude = parseFloat(hit?.lon)
    return Number.isNaN(latitude) || Number.isNaN(longitude) ? null : { latitude, longitude }
  } catch { return null }
}

async function reverseGeocode({ latitude, longitude }) {
  try {
    const res = await fetch(`${NOMINATIM}/reverse?format=jsonv2&zoom=18&addressdetails=1&lat=${latitude}&lon=${longitude}`, { headers: { 'Accept-Language': 'en' } })
    const data = res.ok ? await res.json() : null
    if (!data || data.error) return null
    const a = data.address ?? {}
    const name = data.name || a.amenity || a.leisure || a.building || a.road || a.neighbourhood || a.suburb || a.village || a.city
    if (name) {
      const area = a.city || a.town || a.municipality || a.village
      return area && area !== name ? `${name}, ${area}` : name
    }
    return data.display_name ? data.display_name.split(',').slice(0, 2).join(',').trim() : null
  } catch { return null }
}

/** The signed-in coach's tbl_coaches id (looked up by the login's email hash, then username). */
async function findCoachId(user) {
  if (user?.emailHash) {
    const { data } = await supabase.from('tbl_coaches').select('id').eq('email_hash', user.emailHash).maybeSingle()
    if (data?.id != null) return Number(data.id)
  }
  if (user?.username) {
    const { data } = await supabase.from('tbl_coaches').select('id').ilike('username', user.username).maybeSingle()
    if (data?.id != null) return Number(data.id)
  }
  return null
}

// ─── Venue map ────────────────────────────────────────────────

const pinIcon = L.divIcon({
  className: 'sa-map-pin',
  html: '<i class="bi bi-geo-alt-fill"></i>',
  iconSize: [32, 32],
  iconAnchor: [16, 30],
})

/** Click the map or drag the pin to place the venue; the circle is the check-in geofence. */
function VenueMap({ coords, radius, onPick }) {
  const el = useRef(null)
  const map = useRef(null)
  const onPickRef = useRef(onPick)
  onPickRef.current = onPick

  useEffect(() => {
    const start = coords || DEFAULT_COORDS
    const m = L.map(el.current, { scrollWheelZoom: false }).setView([start.latitude, start.longitude], 16)
    // Satellite: a computer has no GPS, so "my location" is only an estimate; on the photo
    // the coach can put the pin on the actual court or field (the same spot the athletes'
    // phones measure from)
    const streets = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' })
    const satellite = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
      maxZoom: 19,
      attribution: 'Imagery © Esri, Maxar, Earthstar Geographics',
    })
    satellite.addTo(m)
    L.control.layers({ Satellite: satellite, Map: streets }, undefined, { position: 'topright' }).addTo(m)
    const marker = L.marker([start.latitude, start.longitude], { draggable: true, icon: pinIcon }).addTo(m)
    const circle = L.circle([start.latitude, start.longitude], { color: '#0284c7', fillColor: '#38bdf8', fillOpacity: 0.25, weight: 2, radius }).addTo(m)
    const pick = (ll) => { marker.setLatLng(ll); circle.setLatLng(ll); onPickRef.current({ latitude: ll.lat, longitude: ll.lng }) }
    m.on('click', (e) => pick(e.latlng))
    marker.on('drag', () => circle.setLatLng(marker.getLatLng()))
    marker.on('dragend', () => pick(marker.getLatLng()))
    map.current = { m, marker, circle }
    return () => { m.remove(); map.current = null }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Pin moved from outside (venue name lookup, "my location")
  useEffect(() => {
    const cur = map.current
    if (!cur || !coords) return
    const p = cur.marker.getLatLng()
    if (p.lat === coords.latitude && p.lng === coords.longitude) return
    const ll = [coords.latitude, coords.longitude]
    cur.marker.setLatLng(ll); cur.circle.setLatLng(ll); cur.m.panTo(ll)
  }, [coords])

  useEffect(() => { map.current?.circle.setRadius(radius) }, [radius])

  return <div ref={el} className="sa-venue-map" role="application" aria-label="Venue map: click to place the venue pin" />
}

// ─── Drills editor ────────────────────────────────────────────

function Stepper({ label, value, min, max, step, suffix, onChange }) {
  const clamp = (v) => Math.max(min, Math.min(max, v))
  return (
    <div className="d-flex align-items-center gap-2">
      <span className="small fw-semibold text-muted flex-grow-1">{label}</span>
      <button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => onChange(clamp(value - step))} disabled={value <= min} aria-label={`Less ${label.toLowerCase()}`}>−</button>
      <div className="input-group input-group-sm" style={{ width: 92 }}>
        <input className="form-control text-center" inputMode="numeric" value={value} aria-label={label}
          onChange={(e) => { const n = parseInt(e.target.value.replace(/[^0-9]/g, ''), 10); onChange(Number.isNaN(n) ? min : clamp(n)) }} />
        {suffix && <span className="input-group-text">{suffix}</span>}
      </div>
      <button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => onChange(clamp(value + step))} disabled={value >= max} aria-label={`More ${label.toLowerCase()}`}>+</button>
    </div>
  )
}

const REST_MINUTE_PRESETS = [0, 1, 2, 3, 4, 5]
const REST_MAX_S = 600
const REST_STEP_S = 30

/** 0 → "No rest", 90 → "1 min 30 s", 120 → "2 min", 45 → "45 s" */
function formatRest(seconds) {
  if (seconds <= 0) return 'No rest'
  const m = Math.floor(seconds / 60)
  const s = seconds % 60
  if (m === 0) return `${s} s`
  return s === 0 ? `${m} min` : `${m} min ${s} s`
}

/** Rest picked in minutes (0–5 min presets), with − / + for half minutes up to 10 min. value null = drills differ. */
function RestPicker({ label, value, onChange, icon }) {
  const clamp = (v) => Math.max(0, Math.min(REST_MAX_S, v))
  const current = value ?? 0
  return (
    <div className="d-flex flex-wrap align-items-center gap-2">
      <span className="small fw-semibold text-muted flex-grow-1">{icon && <i className={`bi ${icon} me-1 text-sa`} />}{label}</span>
      <button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => onChange(clamp(current - REST_STEP_S))}
        disabled={value != null && current <= 0} aria-label={`Less ${label.toLowerCase()}`}>−</button>
      <span className="fw-bold small text-center" style={{ minWidth: 92 }}>{value == null ? 'Varies' : formatRest(current)}</span>
      <button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => onChange(clamp(current + REST_STEP_S))}
        disabled={current >= REST_MAX_S} aria-label={`More ${label.toLowerCase()}`}>+</button>
      <span className="d-flex flex-wrap gap-1">
        {REST_MINUTE_PRESETS.map((m) => (
          <button key={m} type="button" className={`sa-preset${value === m * 60 ? ' on' : ''}`} aria-pressed={value === m * 60}
            onClick={() => onChange(m * 60)}>{m === 0 ? 'None' : `${m}m`}</button>
        ))}
      </span>
    </div>
  )
}

function SetsReps({ drill, color, onChange, expanded, onExpand }) {
  const unit = drillCountUnit(drill.category, drillWorkoutNames(drill))
  const total = drillTargetTotal(drill)
  if (total == null) {
    return (
      <button type="button" className="btn btn-sm btn-outline-secondary align-self-start" style={{ color, borderColor: color }} onClick={() => { onChange(DEFAULT_TARGET); onExpand(true) }}>
        <i className="bi bi-123 me-1" />Add sets &amp; {unit} (optional)
      </button>
    )
  }
  const restText = drill.restSeconds ? `${formatRest(drill.restSeconds)} rest between sets` : 'no rest between sets'
  // Set: one line with Edit, to keep the card short
  if (!expanded) {
    return (
      <div className="sa-drill-target d-flex align-items-center gap-2" style={{ borderColor: `${color}55` }}>
        <i className="bi bi-123" style={{ color }} />
        <span className="flex-grow-1">
          <span className="d-block fw-bold small">{drill.sets} sets × {drill.reps} {unit}</span>
          <span className="d-block small text-muted">{restText}</span>
        </span>
        <button type="button" className="btn btn-sm btn-link fw-bold text-decoration-none sa-row-btn" style={{ color }} onClick={() => onExpand(true)}
          aria-label={`Edit sets and ${unit}`}><i className="bi bi-pencil me-1" />Edit</button>
      </div>
    )
  }
  return (
    <div className="sa-drill-target d-grid gap-2" style={{ borderColor: `${color}55` }}>
      <div className="d-flex align-items-center gap-2">
        <i className="bi bi-123" style={{ color }} />
        <span className="fw-bold small flex-grow-1">{drill.sets} sets × {drill.reps} {unit}</span>
        <button type="button" className="btn btn-link btn-sm p-0 fw-bold text-decoration-none" style={{ color }} onClick={() => onExpand(false)}
          aria-label={`Done editing sets and ${unit}`}>Done</button>
        <button type="button" className="btn btn-link btn-sm text-danger p-0 fw-semibold text-decoration-none" onClick={() => onChange({ sets: undefined, reps: undefined, restSeconds: undefined })}>Remove</button>
      </div>
      <Stepper label="Sets" value={drill.sets ?? 0} min={1} max={10} step={1} onChange={(v) => onChange({ sets: v })} />
      <Stepper label={unit === 'jumps' ? 'Jumps per set' : unit === 'cones' ? 'Cones per set' : 'Reps per set'} value={drill.reps ?? 0} min={1} max={100} step={1} onChange={(v) => onChange({ reps: v })} />
      <Stepper label="Rest between sets" value={drill.restSeconds ?? 0} min={0} max={300} step={15} suffix="s" onChange={(v) => onChange({ restSeconds: v })} />
      <div className="small text-muted">Done one set at a time: {drillSetsByHand(drill.category, drillWorkoutNames(drill)) ? 'the athlete taps Set done on the watch after each set' : `the watch counts each set's ${unit}`}, then rests before the next set. Workload (ACWR) still uses the drill time.</div>
    </div>
  )
}

/** Most search results shown at once */
const MAX_SEARCH_RESULTS = 8

/**
 * Search box for one drill: finds workouts of every drill type by a similar name
 * (searchWorkouts in drillPlan.js) and shows which type each is in.
 */
function DrillSearch({ drill, index, query, onQuery, onPick, lockedReason }) {
  const matches = query.trim() ? searchWorkouts(query, drill.category) : []
  const shown = matches.slice(0, MAX_SEARCH_RESULTS)
  return (
    <div className="d-grid gap-1">
      <div className="sa-workout-search">
        <i className="bi bi-search text-muted" aria-hidden="true" />
        <input type="search" className="form-control form-control-sm"
          placeholder="Search drills (e.g. tuck jumps)"
          aria-label={`Search all drills for drill ${index + 1}`}
          value={query} onChange={(e) => onQuery(e.target.value)} />
      </div>
      {query.trim() !== '' && shown.length === 0 && (
        <div className="small text-muted text-center py-2">No drill like “{query.trim()}” in any drill type.</div>
      )}
      {shown.map(({ category, workout }) => {
        const cc = CATEGORY_CONFIG[category]
        const sameType = category === drill.category
        const on = sameType && (drill.workouts ?? []).includes(workout.name)
        const locked = on ? null : lockedReason(category, workout.name)
        return (
          <button key={`${category}/${workout.name}`} type="button" aria-pressed={on}
            className="sa-search-row d-flex align-items-center gap-2 text-start"
            style={on ? { borderColor: cc.color, background: cc.bg, color: '#111827' } : undefined}
            disabled={!!locked} title={locked || undefined}
            onClick={() => onPick(category, workout.name)}>
            <span className="flex-grow-1">
              <span className="d-block fw-bold small">{workout.name}</span>
              {(locked || workout.group) && <span className="d-block sa-workout-group">{locked || workout.group}</span>}
            </span>
            <span className="sa-drill-pill" style={{ background: cc.bg, color: cc.color }}><i className={`bi ${cc.icon}`} />{category}</span>
            <i className={`bi ${on ? 'bi-check-circle-fill' : locked ? 'bi-lock' : sameType ? 'bi-plus-circle' : 'bi-arrow-left-right'}`}
              style={{ color: on || sameType ? cc.color : undefined }}
              title={sameType ? undefined : `Switches this drill to ${category}`} />
          </button>
        )
      })}
      {matches.length > shown.length && (
        <div className="small text-muted text-center">{matches.length - shown.length} more: type more of the name to narrow it down</div>
      )}
      {shown.some((m) => m.category !== drill.category) && (
        <div className="small text-muted">Picking a drill of another type switches this drill to that type.</div>
      )}
    </div>
  )
}

/** A drill the coach finished: its workout and plan on one card, with Edit to open it again */
function DrillSummary({ drill, index, isLast, onEdit, onRemove }) {
  const cfg = CATEGORY_CONFIG[drill.category] ?? CATEGORY_CONFIG['Warm-up']
  const workout = (drill.workouts ?? []).join(', ')
  const rest = restAfterDrill(drill)
  const details = [
    `${Number(drill.durationMinutes) || 0} min`,
    drillHasSetsReps(drill.category) && drillTargetTotal(drill) != null ? `${drill.sets} sets × ${drill.reps} ${drillCountUnit(drill.category, drillWorkoutNames(drill))}` : null,
    isLast ? null : rest > 0 ? `${formatRest(rest)} rest after` : 'no rest after',
  ].filter(Boolean).join(' · ')
  return (
    <div className="sa-drill-card sa-drill-summary d-flex align-items-center gap-2">
      <button type="button" className="sa-drill-summary-main flex-grow-1 text-start" onClick={onEdit}
        aria-label={`Drill ${index + 1}: ${workout || 'no workout picked'}, ${details}. Edit`}>
        <span className="d-flex align-items-center gap-2 mb-1">
          <span className="sa-drill-num">#{index + 1}</span>
          <span className="sa-drill-pill" style={{ background: cfg.bg, color: cfg.color }}><i className={`bi ${cfg.icon}`} />{drill.category}</span>
        </span>
        <span className={`d-block fw-bold${workout ? '' : ' text-danger'}`}>{workout || 'No workout picked yet'}</span>
        <span className="d-block small text-muted">{details}</span>
      </button>
      <button type="button" className="btn btn-sm btn-outline-secondary fw-bold sa-row-btn" onClick={onEdit} aria-label={`Edit drill ${index + 1}`}>
        <i className="bi bi-pencil me-1" />Edit
      </button>
      <button type="button" className="sa-icon-btn text-danger" onClick={onRemove} aria-label={`Remove drill ${index + 1}`} title="Remove drill">
        <i className="bi bi-trash3" />
      </button>
    </div>
  )
}

function DrillsEditor({ drills, onChange }) {
  const [collapsed, setCollapsed] = useState([])
  // Search text of each drill's search box, by drill id
  const [queries, setQueries] = useState({})
  const total = drills.reduce((s, d) => s + (Number(d.durationMinutes) || 0), 0)
  const update = (id, changes) => onChange(drills.map((d) => (d.id === id ? { ...d, ...changes } : d)))
  // Drills shown in full (being edited). The others fold into a one-line summary with Edit,
  // so the list stays short: adding a drill folds the ones before it.
  const [openIds, setOpenIds] = useState(() => (drills.length === 1 ? [drills[0].id] : []))
  const openDrill = (id) => setOpenIds((p) => (p.includes(id) ? p : [...p, id]))
  const foldDrill = (id) => setOpenIds((p) => p.filter((x) => x !== id))
  // Drills whose workout list is shown although a workout is picked ("Change"). Once a drill
  // has its workout, the search, types and list hide behind one line, to keep the card short.
  const [choosingIds, setChoosingIds] = useState([])
  const showChooser = (id) => setChoosingIds((p) => (p.includes(id) ? p : [...p, id]))
  const hideChooser = (id) => setChoosingIds((p) => p.filter((x) => x !== id))
  // Drills whose sets × reps steppers are open (otherwise one line with Edit)
  const [targetOpenIds, setTargetOpenIds] = useState([])
  // The rest every drill has (not counting the last), or null when they differ
  const restsBefore = drills.slice(0, -1).map((d) => restAfterDrill(d))
  const sharedRest = restsBefore.length > 0 && restsBefore.every((r) => r === restsBefore[0]) ? restsBefore[0] : null

  // One workout per drill, and each workout in one drill only: once a drill has its workout,
  // the others are locked until it's unticked, and a workout another drill already has is
  // locked here. Returns why `name` can't be picked in `drill` (null = it can).
  const lockedReason = (drill, category, name) => {
    const current = drill.workouts ?? []
    if (category === drill.category && current.includes(name)) return null
    if (current.length > 0) return `Untick ${current[0]} first`
    const other = drills.findIndex((d) => d.id !== drill.id && d.category === category && (d.workouts ?? []).includes(name))
    return other >= 0 ? `Already in drill #${other + 1}` : null
  }

  // Tick / untick a workout card (locked ones can't be ticked)
  const toggleWorkout = (drill, name) => {
    const picked = drill.workouts ?? []
    if (picked.includes(name)) return update(drill.id, { workouts: picked.filter((x) => x !== name) })
    if (lockedReason(drill, drill.category, name)) return
    update(drill.id, { workouts: [name] })
    hideChooser(drill.id)
  }

  // A workout picked from the search: one of this drill's type is toggled like a card; one of
  // another type switches the drill to that type with that workout. Locked ones can't be picked.
  const pickFromSearch = (drill, category, name) => {
    const picked = drill.workouts ?? []
    if (!(category === drill.category && picked.includes(name)) && lockedReason(drill, category, name)) return
    if (category === drill.category) {
      toggleWorkout(drill, name)
    } else {
      update(drill.id, {
        category, workouts: [name],
        ...(drillHasSetsReps(category) ? {} : { sets: undefined, reps: undefined, restSeconds: undefined }),
      })
      hideChooser(drill.id)
    }
    // Back to the drill's list, open, with the pick showing
    setQueries((p) => ({ ...p, [drill.id]: '' }))
    setCollapsed((p) => p.filter((x) => x !== drill.id))
  }

  return (
    <div className="d-grid gap-3">
      <div className="sa-drill-summary d-flex justify-content-between align-items-center">
        <span className="fw-bold"><i className="bi bi-clipboard-check me-2 text-sa" />{drills.length} {drills.length === 1 ? 'drill' : 'drills'} planned</span>
        <span className="sa-badge green"><i className="bi bi-clock me-1" />{total} min total</span>
      </div>

      {/* Rest between drills, for all drills at once */}
      {drills.length > 1 && (
        <div className="sa-drill-card d-grid gap-1">
          <RestPicker label="Rest between drills" icon="bi-hourglass-split" value={sharedRest}
            onChange={(v) => onChange(drills.map((d) => ({ ...d, restAfterSeconds: v })))} />
          <div className="small text-muted">
            {sharedRest == null
              ? 'Each drill has its own rest. Pick one here to use it for every drill.'
              : 'Used after every drill. You can still change one drill below.'}
          </div>
        </div>
      )}

      {drills.map((drill, i) => {
        const cfg = CATEGORY_CONFIG[drill.category]
        const open = !collapsed.includes(drill.id)
        const picked = drill.workouts ?? []
        const pickedWorkout = picked.join(', ')
        const choosing = !pickedWorkout || choosingIds.includes(drill.id)
        if (!openIds.includes(drill.id)) {
          return (
            <DrillSummary key={drill.id} drill={drill} index={i} isLast={i === drills.length - 1}
              onEdit={() => openDrill(drill.id)}
              onRemove={() => onChange(drills.filter((d) => d.id !== drill.id))} />
          )
        }
        return (
          <div key={drill.id} className="sa-drill-card d-grid gap-2">
            <div className="d-flex align-items-center gap-2">
              <span className="sa-drill-num">#{i + 1}</span>
              <span className="sa-drill-pill" style={{ background: cfg.bg, color: cfg.color }}><i className={`bi ${cfg.icon}`} />{drill.category}</span>
              <span className="flex-grow-1" />
              <button type="button" className="btn btn-sm btn-link fw-bold text-decoration-none sa-row-btn" onClick={() => foldDrill(drill.id)}
                aria-label={`Done editing drill ${i + 1}`}>
                <i className="bi bi-check-lg me-1" />Done
              </button>
              <button type="button" className="sa-icon-btn text-danger" onClick={() => onChange(drills.filter((d) => d.id !== drill.id))} aria-label={`Remove drill ${i + 1}`} title="Remove drill">
                <i className="bi bi-trash3" />
              </button>
            </div>

            {/* Workout picked: one line with Change instead of the search, types and list */}
            {!choosing && (
              <div className="sa-picked-row d-flex align-items-center gap-2" style={{ borderColor: `${cfg.color}55`, background: `${cfg.bg}88` }}>
                <i className="bi bi-check-circle-fill" style={{ color: cfg.color }} />
                <span className="flex-grow-1" style={{ minWidth: 0 }}>
                  <span className="d-block fw-bold">{pickedWorkout}</span>
                  <span className="d-block small text-muted">Tracks: {TRACKS[drill.category]}</span>
                </span>
                <button type="button" className="btn btn-sm btn-link fw-bold text-decoration-none sa-row-btn" style={{ color: cfg.color }}
                  onClick={() => showChooser(drill.id)} aria-label={`Change the workout of drill ${i + 1}`}>
                  <i className="bi bi-arrow-left-right me-1" />Change
                </button>
              </div>
            )}
            {choosing && pickedWorkout && (
              <div className="d-flex align-items-center gap-2">
                <span className="small fw-semibold text-muted flex-grow-1">Untick {pickedWorkout} to pick another</span>
                <button type="button" className="btn btn-sm btn-link fw-bold text-decoration-none p-0" onClick={() => hideChooser(drill.id)}>Keep it</button>
              </div>
            )}
            {choosing && (<>
            {/* Search every drill type by name: shows which type a drill is in */}
            <DrillSearch drill={drill} index={i} query={queries[drill.id] ?? ''}
              onQuery={(text) => setQueries((p) => ({ ...p, [drill.id]: text }))}
              onPick={(category, name) => pickFromSearch(drill, category, name)}
              lockedReason={(category, name) => lockedReason(drill, category, name)} />

            <div className="d-flex flex-wrap gap-1" role="radiogroup" aria-label={`Drill ${i + 1} type`}>
              {DRILL_CATEGORIES.map((c) => {
                const cc = CATEGORY_CONFIG[c]
                const on = c === drill.category
                return (
                  <button key={c} type="button" role="radio" aria-checked={on}
                    className="sa-drill-type"
                    style={on ? { background: cc.bg, color: cc.color, borderColor: cc.color } : undefined}
                    onClick={() => {
                      if (on) return
                      // A new type means a new workout list: start its search empty
                      setQueries((p) => ({ ...p, [drill.id]: '' }))
                      update(drill.id, {
                        category: c, workouts: [],
                        ...(drillHasSetsReps(c) ? {} : { sets: undefined, reps: undefined, restSeconds: undefined }),
                      })
                    }}>
                    <i className={`bi ${cc.icon}`} style={{ color: cc.color }} />{c}
                  </button>
                )
              })}
            </div>

            <div className="sa-drill-sensors d-flex align-items-center gap-2">
              <i className="bi bi-smartwatch" style={{ color: cfg.color }} />
              <div className="small">
                <div className="fw-bold">Tracks: {TRACKS[drill.category]}</div>
                <div className="text-muted">Watch sensors: {SENSORS[drill.category]}</div>
              </div>
            </div>

            <button type="button" className="sa-drill-suggest-head" aria-expanded={open}
              onClick={() => setCollapsed((p) => (p.includes(drill.id) ? p.filter((x) => x !== drill.id) : [...p, drill.id]))}>
              <i className="bi bi-lightbulb" style={{ color: cfg.color }} />
              <span className="flex-grow-1 text-start fw-bold small">{drill.category} drills</span>
              {picked.length > 0 && <span className="small fw-bold" style={{ color: cfg.color }}>{picked.length} selected</span>}
              <i className={`bi ${open ? 'bi-chevron-up' : 'bi-chevron-down'} text-muted`} />
            </button>
            {open && (
              <div className="sa-workouts">
                {(WORKOUT_SUGGESTIONS[drill.category] || []).map((w) => {
                  const on = picked.includes(w.name)
                  const locked = on ? null : lockedReason(drill, drill.category, w.name)
                  return (
                    <button key={w.name} type="button" aria-pressed={on}
                      className={`sa-workout${on ? ' on' : ''}`}
                      style={on ? { borderColor: cfg.color, background: cfg.bg, color: '#111827' } : undefined}
                      disabled={!!locked} title={locked || undefined}
                      onClick={() => toggleWorkout(drill, w.name)}>
                      <span className="d-flex justify-content-between gap-2">
                        <span className="fw-bold small">{w.name}</span>
                        <i className={`bi ${on ? 'bi-check-circle-fill' : locked ? 'bi-lock' : 'bi-circle'}`} style={{ color: on ? cfg.color : undefined }} />
                      </span>
                      {locked && <span className="sa-workout-group fw-bold">{locked}</span>}
                      {w.group && <span className="sa-workout-group">{w.group}</span>}
                      <span className="sa-workout-desc">{w.description}</span>
                      <span className="sa-workout-min">~{w.minutes} min</span>
                    </button>
                  )
                })}
              </div>
            )}
            </>)}

            <div className="d-flex flex-wrap align-items-center gap-2">
              <span className="small fw-semibold text-muted me-1">Duration</span>
              <button type="button" className="btn btn-sm btn-outline-secondary" aria-label="5 minutes less"
                onClick={() => update(drill.id, { durationMinutes: Math.max(1, (Number(drill.durationMinutes) || 0) - 5) })}>−</button>
              <div className="input-group input-group-sm" style={{ width: 104 }}>
                <input className="form-control text-center" inputMode="numeric" aria-label={`Drill ${i + 1} duration in minutes`}
                  value={drill.durationMinutes || ''}
                  onChange={(e) => { const n = parseInt(e.target.value.replace(/[^0-9]/g, ''), 10); update(drill.id, { durationMinutes: Number.isNaN(n) ? 0 : n }) }} />
                <span className="input-group-text">min</span>
              </div>
              <button type="button" className="btn btn-sm btn-outline-secondary" aria-label="5 minutes more"
                onClick={() => update(drill.id, { durationMinutes: Math.min(120, (Number(drill.durationMinutes) || 0) + 5) })}>+</button>
              <span className="d-flex flex-wrap gap-1 ms-md-2">
                {[5, 10, 15, 20, 30, 45].map((p) => (
                  <button key={p} type="button" className={`sa-preset${drill.durationMinutes === p ? ' on' : ''}`} onClick={() => update(drill.id, { durationMinutes: p })}>{p}m</button>
                ))}
              </span>
            </div>

            {drillHasSetsReps(drill.category) && (
              <SetsReps drill={drill} color={cfg.color} onChange={(c) => update(drill.id, c)}
                expanded={targetOpenIds.includes(drill.id)}
                onExpand={(open) => setTargetOpenIds((p) => (open ? (p.includes(drill.id) ? p : [...p, drill.id]) : p.filter((x) => x !== drill.id)))} />
            )}

            {/* Rest before the next drill (not after the last one) */}
            {i < drills.length - 1 && (
              <RestPicker label="Rest after this drill" value={restAfterDrill(drill)}
                onChange={(v) => update(drill.id, { restAfterSeconds: v })} />
            )}
          </div>
        )
      })}

      {drills.length === 0 && (
        <div className="sa-drill-empty text-center">
          <i className="bi bi-clipboard fs-3 text-sa" />
          <div className="fw-bold mt-1">No drills added yet</div>
          <div className="small text-muted">Add a block for each part of the session. Pick a drill type, the drills to do, and how long it lasts.</div>
        </div>
      )}

      <button type="button" className="btn btn-outline-secondary fw-bold"
        onClick={() => {
          // Same rest as the coach chose for the drill before it
          const last = drills[drills.length - 1]
          const id = newId()
          onChange([...drills, {
            id, name: '', durationMinutes: 15, category: 'Warm-up',
            ...(last?.restAfterSeconds != null ? { restAfterSeconds: last.restAfterSeconds } : {}),
          }])
          // Only the new drill open: the ones before fold into their summary (Edit opens them)
          setOpenIds([id])
        }}>
        <i className="bi bi-plus-lg me-1" />Add drill
      </button>    </div>
  )
}

// ─── Page ─────────────────────────────────────────────────────

/** A stored time ("3:00 PM", "15:00") as the time input's "HH:MM", or ''. */
const toTimeInput = (t) => {
  const m = clockMinutes(t)
  return m == null ? '' : `${pad(Math.floor(m / 60) % 24)}:${pad(m % 60)}`
}

/**
 * Add a session, or edit one ([session]: the stored row). Editing keeps who created it;
 * everything else on the form is saved over the session.
 */
export function AddSession({ user, session = null, onCancel, onCreated, onSaved }) {
  const editing = !!session
  const [title, setTitle] = useState(session?.title ?? '')
  const [sessionType, setSessionType] = useState(session?.session_type || 'training')
  const [date, setDate] = useState(session?.date || todayInput)
  const [startTime, setStartTime] = useState(() => toTimeInput(session?.start_time))
  const [endTime, setEndTime] = useState(() => toTimeInput(session?.end_time))
  const [locationType, setLocationType] = useState(session?.location_type || 'venue')
  const [venueName, setVenueName] = useState(session?.venue_name || '')
  const [venueCoords, setVenueCoords] = useState(() =>
    session?.latitude != null && session?.longitude != null
      ? { latitude: Number(session.latitude), longitude: Number(session.longitude) }
      : null)
  const [geofenceRadius, setGeofenceRadius] = useState(String(session?.geofence_radius ?? 40))
  const [drills, setDrills] = useState(() =>
    (Array.isArray(session?.drills) ? session.drills : []).map((d) => {
      // Old drill types (e.g. Jumping) open as the type they're done as now; their workouts
      // aren't in that type's list, so they're picked again (as on the phone)
      const category = normalizeCategory(d.category)
      return {
        ...d, id: d.id || newId(), category, ...(category === d.category ? {} : { workouts: [] }),
        // Warm-up and Running no longer have sets × reps
        ...(drillHasSetsReps(category) ? {} : { sets: undefined, reps: undefined, restSeconds: undefined }),
      }
    }))
  const [saving, setSaving] = useState(false)
  const [searchingVenue, setSearchingVenue] = useState(false)
  const [locating, setLocating] = useState(false)
  // How precise the browser's location was (m), shown when it's only a rough estimate
  const [locAccuracy, setLocAccuracy] = useState(null)
  const [error, setError] = useState(null)
  // Venue name filled in from the pin (reverse lookup): don't look it up again. When editing,
  // the saved name already has its saved pin: looking it up would move the pin.
  const autoFilledName = useRef(session?.venue_name?.trim() || null)
  const nameRequest = useRef(0)

  // Looked up while the form is filled in, so Save only has to send the session
  const coachIdRef = useRef(null)
  useEffect(() => { coachIdRef.current = findCoachId(user).catch(() => null) }, [user])

  // Where the map starts: the browser's location if the coach allows it
  useEffect(() => {
    if (!navigator.geolocation) return
    navigator.geolocation.getCurrentPosition(
      (p) => setVenueCoords((c) => c ?? { latitude: p.coords.latitude, longitude: p.coords.longitude }),
      () => {},
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 },
    )
  }, [])

  // Typing a venue name moves the pin to that place
  useEffect(() => {
    const name = venueName.trim()
    if (locationType !== 'venue' || name.length < 3 || name === autoFilledName.current) return
    let cancelled = false
    const t = setTimeout(async () => {
      setSearchingVenue(true)
      const point = await geocodePlace(name)
      if (!cancelled) { setSearchingVenue(false); if (point) setVenueCoords(point) }
    }, 800)
    return () => { cancelled = true; clearTimeout(t); setSearchingVenue(false) }
  }, [venueName, locationType])

  // Pin placed on the map: fill the venue name with that place (Nominatim allows ~1 request/s)
  const pickOnMap = async (point, fromMap = false) => {
    if (fromMap) setLocAccuracy(null) // placed by hand: exact
    setVenueCoords(point)
    const id = ++nameRequest.current
    await new Promise((r) => setTimeout(r, 500))
    if (id !== nameRequest.current) return
    const name = await reverseGeocode(point)
    if (id !== nameRequest.current || !name) return
    autoFilledName.current = name
    setVenueName(name)
  }

  // Exact position: listens to GPS (phones/tablets) for up to 20 s and keeps the most precise
  // fix, stopping early at ~10 m. The first answer is often the network's rough estimate, which
  // put the pin in a different place each time. Laptops without GPS only have that estimate.
  const useMyLocation = () => {
    if (!navigator.geolocation) { setError('This browser cannot share its location.'); return }
    setLocating(true)
    let best = null
    let id = null
    const finish = () => {
      if (id != null) navigator.geolocation.clearWatch(id)
      id = null
      clearTimeout(timer)
      setLocating(false)
      if (best) {
        pickOnMap({ latitude: best.latitude, longitude: best.longitude })
        setLocAccuracy(Math.round(best.accuracy))
      } else setError('Could not get your location. Allow location access in the browser, or click the map.')
    }
    const timer = setTimeout(finish, 20000)
    id = navigator.geolocation.watchPosition(
      (p) => {
        const acc = p.coords.accuracy
        if (best && acc >= best.accuracy) return
        best = { latitude: p.coords.latitude, longitude: p.coords.longitude, accuracy: acc }
        setVenueCoords({ latitude: best.latitude, longitude: best.longitude })
        if (acc <= 10) finish()
      },
      () => finish(),
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 },
    )
  }

  // The session ends when its drills do: start + the total drill time (set by hand only with no drills)
  const totalDurationMinutes = useMemo(() => drills.reduce((s, d) => s + (Number(d.durationMinutes) || 0), 0), [drills])
  const endIsAuto = totalDurationMinutes > 0
  const startMins = toMinutes(startTime)
  const endMins = endIsAuto ? (startMins == null ? null : startMins + totalDurationMinutes) : toMinutes(endTime)
  const shownEnd = endMins == null ? '' : `${pad(Math.floor(endMins / 60) % 24)}:${pad(endMins % 60)}`
  const radius = Math.max(10, Number(geofenceRadius) || 40)

  const submit = async (e) => {
    e.preventDefault()
    setError(null)
    if (!title.trim()) return setError('Please enter a title for the session.')
    if (!date) return setError('Please pick a date for the session.')
    if (locationType === 'venue' && !venueName.trim()) return setError('Please enter a venue name for this session.')
    // Times are stored without a date, so the session has to end on the day it starts
    if (startMins != null && endMins != null && endMins >= 24 * 60) {
      return setError(`Starting at ${toDbTime(startMins)}, ${totalDurationMinutes} min of drills would run past midnight. Choose an earlier start time or shorten the drills.`)
    }

    setSaving(true)
    try {
      const venue = locationType === 'venue'
      const coachId = (await coachIdRef.current) ?? (await findCoachId(user).catch(() => null))
      const row = {
        title: title.trim(),
        session_type: sessionType,
        date,
        start_time: toDbTime(startMins),
        end_time: toDbTime(endMins),
        location_type: locationType,
        venue_name: venue ? venueName.trim() : null,
        latitude: venue ? venueCoords?.latitude ?? null : null,
        longitude: venue ? venueCoords?.longitude ?? null : null,
        geofence_radius: venue ? Number(geofenceRadius) || 40 : null,
        // Same drill objects the phone saves; the name is what the athlete sees
        drills: drills.map((d, i) => ({
          ...d,
          name: d.workouts?.length ? d.workouts.join(', ') : `Drill ${i + 1}: ${d.category}`,
        })),
        total_duration_minutes: totalDurationMinutes,
      }
      if (editing) {
        // Who created it stays as it was
        const { data, error: err } = await supabase.from('tbl_sessions').update(row).eq('id', session.id).select('id')
        if (err) throw new Error(err.message || 'Could not save the changes.')
        if (!data?.length) throw new Error('You do not have permission to change this session.')
        onSaved?.(session.id, row.title)
        return
      }
      // A session belongs to one team: the one the portal is showing
      const teamId = getActiveTeamId()
      if (teamId == null) throw new Error('Choose or create a team first (Teams & codes), then add the session.')
      row.team_id = teamId
      row.coach_id = coachId
      row.coach_name = maskFullName(`${user?.firstName || ''} ${user?.lastName || ''}`) || null
      const { data, error: err } = await supabase.from('tbl_sessions').insert(row).select('id').single()
      if (err) throw new Error(err.message || 'Could not save the session.')
      onCreated?.(data?.id, row.title)
    } catch (err) {
      setError(err.message || 'Failed to save session. Please try again.')
      setSaving(false)
    }
  }

  return (
    <>
      <button className="sa-back" onClick={onCancel}><i className="bi bi-arrow-left" />{editing ? 'Back' : 'All sessions'}</button>
      <PageHeader crumb={editing ? `Sessions / ${session.title}` : 'Sessions'} title={editing ? 'Edit session' : 'Add session'} />

      <form onSubmit={submit} noValidate className="sa-add-session">
        <div className="row g-3">
          <div className="col-xl-6 d-grid gap-3 align-content-start">
            <section className="sa-card p-3">
              <h2 className="sa-card-title mb-3">Session details</h2>
              <label className="form-label small fw-semibold" htmlFor="as-title">Session title</label>
              <input id="as-title" className="form-control mb-3" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Tuesday conditioning" maxLength={80} />
              <div className="form-label small fw-semibold" id="as-type-label">Session type</div>
              <div className="btn-group w-100" role="group" aria-labelledby="as-type-label">
                {[['training', 'Training'], ['sc', 'S&C']].map(([v, l]) => (
                  <button key={v} type="button" className={`btn ${sessionType === v ? 'btn-sa' : 'btn-outline-secondary'}`} aria-pressed={sessionType === v} onClick={() => setSessionType(v)}>{l}</button>
                ))}
              </div>
            </section>

            <section className="sa-card p-3">
              <h2 className="sa-card-title mb-3">Schedule</h2>
              <label className="form-label small fw-semibold" htmlFor="as-date">Date</label>
              <input id="as-date" type="date" className="form-control mb-3" value={date} onChange={(e) => setDate(e.target.value)} />
              <div className="row g-2">
                <div className="col-6">
                  <label className="form-label small fw-semibold" htmlFor="as-start">Start time</label>
                  <input id="as-start" type="time" className="form-control" value={startTime} onChange={(e) => setStartTime(e.target.value)} />
                </div>
                <div className="col-6">
                  <label className="form-label small fw-semibold" htmlFor="as-end">End time</label>
                  <input id="as-end" type="time" className="form-control" value={endIsAuto ? shownEnd : endTime} readOnly={endIsAuto} disabled={endIsAuto}
                    onChange={(e) => setEndTime(e.target.value)} />
                </div>
              </div>
              {endIsAuto && (
                <div className="small text-muted mt-2">
                  <i className="bi bi-hourglass-split me-1" />
                  {startMins != null
                    ? `Ends ${totalDurationMinutes} min after the start: the total of the drills.`
                    : `Set a start time: the end time is the start plus the ${totalDurationMinutes} min of drills.`}
                </div>
              )}
            </section>

            <section className="sa-card p-3">
              <h2 className="sa-card-title mb-3">Location</h2>
              <div className="btn-group w-100 mb-3" role="group" aria-label="Location type">
                {[['venue', 'Venue', 'bi-geo-alt'], ['at_home', 'At home', 'bi-house']].map(([v, l, ic]) => (
                  <button key={v} type="button" className={`btn ${locationType === v ? 'btn-sa' : 'btn-outline-secondary'}`} aria-pressed={locationType === v} onClick={() => setLocationType(v)}>
                    <i className={`bi ${ic} me-1`} />{l}
                  </button>
                ))}
              </div>

              {locationType === 'venue' ? (
                <>
                  <label className="form-label small fw-semibold" htmlFor="as-venue">Venue name</label>
                  <div className="input-group mb-2">
                    <span className="input-group-text"><i className="bi bi-geo-alt" /></span>
                    <input id="as-venue" className="form-control" value={venueName} onChange={(e) => setVenueName(e.target.value)} placeholder="e.g. EVSU Ormoc Gymnasium" />
                    {searchingVenue && <span className="input-group-text"><span className="spinner-border spinner-border-sm" aria-label="Finding place" /></span>}
                    <button type="button" className="btn btn-outline-secondary" onClick={useMyLocation} disabled={locating} title="Use my location">
                      {locating ? <span className="spinner-border spinner-border-sm" /> : <i className="bi bi-crosshair" />}
                    </button>
                  </div>
                  <VenueMap coords={venueCoords} radius={radius} onPick={(p) => pickOnMap(p, true)} />
                  {locAccuracy != null && locAccuracy > 25 ? (
                    <div className="sa-info small my-2" role="status">
                      <i className="bi bi-exclamation-triangle text-warning me-2" />
                      This computer only knows its location to about ±{locAccuracy} m (no GPS). Drag the pin onto the court or
                      field on the satellite view, or set the venue from the coach app on your phone.
                    </div>
                  ) : (
                    <div className="small text-muted text-center fst-italic my-2">
                      Click the satellite view to place the venue pin on the court or field, or drag it to adjust
                      {locAccuracy != null && ` · GPS ±${locAccuracy} m`}
                    </div>
                  )}
                  <label className="form-label small fw-semibold" htmlFor="as-radius">Geofence radius</label>
                  <div className="input-group mb-2" style={{ maxWidth: 220 }}>
                    <span className="input-group-text"><i className="bi bi-bullseye" /></span>
                    <input id="as-radius" className="form-control" inputMode="numeric" value={geofenceRadius} onChange={(e) => setGeofenceRadius(e.target.value.replace(/[^0-9]/g, ''))} />
                    <span className="input-group-text">m</span>
                  </div>
                  <div className="sa-info small"><i className="bi bi-smartwatch text-sa me-2" />Wear OS will auto-check-in when the athlete enters the {geofenceRadius || 40} m geofence</div>
                </>
              ) : (
                <div className="sa-info d-flex align-items-center gap-3">
                  <i className="bi bi-house fs-5 text-sa" />
                  <div><div className="fw-semibold">At-home session</div><div className="small text-muted">No location tracking — the athlete trains at home</div></div>
                </div>
              )}
            </section>
          </div>

          <div className="col-xl-6">
            <section className="sa-card p-3">
              <h2 className="sa-card-title mb-3">Drills</h2>
              <DrillsEditor drills={drills} onChange={setDrills} />
            </section>
          </div>
        </div>

        {error && <div className="alert alert-danger mt-3 mb-0" role="alert">{error}</div>}

        <div className="d-flex flex-wrap align-items-center gap-2 mt-3">
          <button type="submit" className="btn btn-sa px-4 fw-semibold" disabled={saving}>
            {saving ? <><span className="spinner-border spinner-border-sm me-2" />Saving session…</> : editing ? 'Save changes' : 'Create session'}
          </button>
          <button type="button" className="btn btn-outline-secondary" onClick={onCancel} disabled={saving}>Cancel</button>
          <span className="small text-muted ms-md-2">Athletes' devices will receive a push notification · Check-in window ±15 min</span>
        </div>
      </form>
    </>
  )
}
