import { useEffect, useState } from 'react'
import { supabase } from '../supabaseClient'

/**
 * Profile pictures on the web portal: the same `avatars` bucket and tbl_profile_photos rows
 * the phone app uses (Mobile/supabase_profile_photos.sql).
 *
 * The coach changes their own picture here (like the phone's Profile tab). Athletes' pictures
 * are only shown: they are what face checks compare with.
 */

const BUCKET = 'avatars'
/** Largest file accepted before it is shrunk (phone photos are a few MB) */
const MAX_FILE_BYTES = 15 * 1024 * 1024
/** Side of the square picture that is stored */
const SIDE = 640

/** Public address of a stored picture; `?v=` makes browsers fetch a changed one. */
export const photoUrl = (path, updatedAt) =>
  `${supabase.storage.from(BUCKET).getPublicUrl(path).data.publicUrl}?v=${encodeURIComponent(updatedAt || '')}`

// Lets every place that shows the coach's picture (top bar, Settings) update after a change
const listeners = new Set()
let version = 0
const announce = () => { version += 1; listeners.forEach((l) => l(version)) }
function usePhotoVersion() {
  const [v, setV] = useState(version)
  useEffect(() => { listeners.add(setV); return () => { listeners.delete(setV) } }, [])
  return v
}

/**
 * The signed-in coach's profile picture, or null. Needs a Supabase Auth session; without one
 * (e.g. email not confirmed) it is looked up by the login's email hash.
 */
export function useProfilePhoto(emailHash) {
  const [url, setUrl] = useState(null)
  const v = usePhotoVersion()
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const { data: { session } } = await supabase.auth.getSession()
      const uid = session?.user?.id
      let row = null
      if (uid) {
        ;({ data: row } = await supabase.from('tbl_profile_photos').select('storage_path, updated_at').eq('user_id', uid).maybeSingle())
      }
      if (!row && emailHash) {
        const { data } = await supabase.rpc('profile_photo_for_email_hash', { p_email_hash: emailHash })
        row = Array.isArray(data) ? data[0] : data
      }
      if (cancelled) return
      setUrl(row?.storage_path ? photoUrl(row.storage_path, row.updated_at) : null)
    })().catch(() => {})
    return () => { cancelled = true }
  }, [emailHash, v])
  return url
}

/** The picked file as a square JPEG (centre crop), small enough to load fast everywhere. */
async function squareJpeg(file) {
  if (!file || !file.type?.startsWith('image/')) throw new Error('Choose an image file (JPG or PNG).')
  if (file.size > MAX_FILE_BYTES) throw new Error('That picture is too large. Choose one under 15 MB.')
  const src = URL.createObjectURL(file)
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image()
      i.onload = () => resolve(i)
      i.onerror = () => reject(new Error('That picture could not be opened. Try a JPG or PNG.'))
      i.src = src
    })
    const crop = Math.min(img.naturalWidth, img.naturalHeight)
    const side = Math.min(SIDE, crop)
    const canvas = document.createElement('canvas')
    canvas.width = side
    canvas.height = side
    canvas.getContext('2d').drawImage(
      img,
      (img.naturalWidth - crop) / 2, (img.naturalHeight - crop) / 2, crop, crop,
      0, 0, side, side,
    )
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85))
    if (!blob) throw new Error('That picture could not be prepared. Try another one.')
    return blob
  } finally {
    URL.revokeObjectURL(src)
  }
}

/** The coach's Supabase Auth id; pictures are stored in a folder named after it. */
async function myAuthId() {
  const { data: { session } } = await supabase.auth.getSession()
  const uid = session?.user?.id
  if (!uid) {
    throw new Error('Pictures need a confirmed sign-in. Confirm your email from the message we sent, then sign in again.')
  }
  return uid
}

function readable(error, fallback) {
  const m = error?.message || ''
  if (/fetch|network/i.test(m)) return new Error('Couldn’t reach the server. Check your internet connection.')
  return new Error(m || fallback)
}

async function upload(path, blob) {
  const { error } = await supabase.storage.from(BUCKET).upload(path, blob, { contentType: 'image/jpeg', upsert: false })
  if (error) throw readable(error, 'Could not upload the picture.')
}

/** Replaces the signed-in coach's own picture. */
export async function changeMyPhoto(file) {
  const blob = await squareJpeg(file)
  const uid = await myAuthId()
  const { data: existing } = await supabase.from('tbl_profile_photos').select('storage_path').eq('user_id', uid).maybeSingle()
  // A new file name every time, so browsers never show the old picture from their cache
  const path = `${uid}/avatar-${Date.now()}.jpg`
  await upload(path, blob)
  const { error } = await supabase
    .from('tbl_profile_photos')
    .upsert({ user_id: uid, storage_path: path, updated_at: new Date().toISOString() })
  if (error) {
    await supabase.storage.from(BUCKET).remove([path])
    throw readable(error, 'Could not save the picture.')
  }
  if (existing?.storage_path && existing.storage_path !== path) {
    await supabase.storage.from(BUCKET).remove([existing.storage_path])
  }
  announce()
}
