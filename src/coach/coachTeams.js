import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../supabaseClient'

/**
 * The coach's teams and their join codes (Mobile/supabase_teams.sql), and which team the
 * portal is showing. A coach can run several teams; the portal shows ONE at a time, so
 * athletes of different teams are never listed or compared together. The database already
 * limits a coach to their own teams.
 */

const ACTIVE_KEY = 'smartathlete.team'
const listeners = new Set()

/** "K7P4QX" -> "K7P-4QX" */
export function formatJoinCode(code) {
  const c = String(code ?? '').replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 6)
  return c.length > 3 ? `${c.slice(0, 3)}-${c.slice(3)}` : c
}

export function getActiveTeamId() {
  try {
    const v = localStorage.getItem(ACTIVE_KEY)
    return v ? Number(v) || null : null
  } catch { return null }
}

export function setActiveTeamId(id) {
  try {
    if (id == null) localStorage.removeItem(ACTIVE_KEY)
    else localStorage.setItem(ACTIVE_KEY, String(id))
  } catch { /* storage blocked */ }
  listeners.forEach((l) => { try { l() } catch { /* ignore */ } })
}

export function clearActiveTeam() {
  try { localStorage.removeItem(ACTIVE_KEY) } catch { /* ignore */ }
}

function readable(error, fallback) {
  switch (error?.hint) {
    case 'team_name_taken': return new Error('You already have a team with that name.')
    case 'bad_team_name': return new Error('Team names are 1 to 60 characters.')
    case 'not_a_coach': return new Error('Only a signed-in coach can do this. Please sign in again.')
    case 'not_your_team':
    case 'not_your_athlete': return new Error("That isn't one of your teams.")
    default: return new Error(error?.message || fallback)
  }
}

/** The coach's teams with athlete counts. Throws when the server can't be reached. */
export async function listMyTeams() {
  const { data: ids, error } = await supabase.rpc('sa_coach_team_ids')
  if (error) throw error
  const teamIds = (Array.isArray(ids) ? ids : []).map(Number)
  if (!teamIds.length) return []
  const [t, a] = await Promise.all([
    supabase.from('tbl_teams').select('id, name, join_code, code_updated_at').in('id', teamIds).order('name'),
    supabase.from('tbl_athletes').select('team_id').in('team_id', teamIds),
  ])
  if (t.error) throw t.error
  const counts = new Map()
  ;(a.data || []).forEach((r) => counts.set(Number(r.team_id), (counts.get(Number(r.team_id)) || 0) + 1))
  return (t.data || []).map((r) => ({
    id: Number(r.id),
    name: r.name,
    joinCode: formatJoinCode(r.join_code),
    athleteCount: counts.get(Number(r.id)) || 0,
    codeUpdatedAt: r.code_updated_at,
  }))
}

export async function createTeam(name) {
  const { data, error } = await supabase.rpc('create_team', { p_name: name.trim() })
  if (error || !data) throw readable(error, 'Could not create the team.')
  const row = Array.isArray(data) ? data[0] : data
  return { id: Number(row.id), name: row.name, joinCode: formatJoinCode(row.join_code) }
}

export async function renameTeam(teamId, name) {
  const { error } = await supabase.rpc('rename_team', { p_team_id: teamId, p_name: name.trim() })
  if (error) throw readable(error, 'Could not rename the team.')
}

/** The old code stops working; athletes already on the team stay. Returns the new code. */
export async function newTeamCode(teamId) {
  const { data, error } = await supabase.rpc('new_team_code', { p_team_id: teamId })
  if (error || !data) throw readable(error, 'Could not make a new code.')
  return formatJoinCode(data)
}

export async function moveAthleteToTeam(athleteId, teamId) {
  const { error } = await supabase.rpc('move_athlete_to_team', { p_athlete_id: athleteId, p_team_id: teamId })
  if (error) throw readable(error, 'Could not move the athlete.')
}

export async function removeAthleteFromTeam(athleteId) {
  const { error } = await supabase.rpc('remove_athlete_from_team', { p_athlete_id: athleteId })
  if (error) throw readable(error, 'Could not remove the athlete.')
}

/**
 * The coach's teams and the active one. The active team is kept valid: when it isn't one of
 * the coach's teams (first visit, team gone), the first team is chosen.
 */
export function useCoachTeams() {
  const [teams, setTeams] = useState(null) // null: loading
  const [activeTeamId, setActive] = useState(getActiveTeamId)
  const [error, setError] = useState(null)

  const reload = useCallback(async () => {
    try {
      const list = await listMyTeams()
      setTeams(list)
      setError(null)
      const current = getActiveTeamId()
      if (!list.some((t) => t.id === current)) setActiveTeamId(list[0]?.id ?? null)
      setActive(getActiveTeamId())
    } catch (e) {
      setError(e?.message || 'Could not load your teams.')
      setTeams((t) => t ?? [])
    }
  }, [])

  useEffect(() => {
    reload()
    const l = () => setActive(getActiveTeamId())
    listeners.add(l)
    return () => listeners.delete(l)
  }, [reload])

  const activeTeam = (teams || []).find((t) => t.id === activeTeamId) || null
  return { teams, activeTeam, activeTeamId, error, reload, setActiveTeamId }
}
