import { useEffect, useRef, useState } from 'react'
import { supabase } from '../supabaseClient'
import { emailHash, hashPassword, maskEmail } from '../privacy'

// Same rules as the mobile app (Mobile/lib/passwordValidation.ts)
const PASSWORD_RULES = [
  { key: 'length', label: 'At least 8 characters', test: (p) => p.length >= 8 },
  { key: 'upper', label: 'An uppercase letter (A-Z)', test: (p) => /[A-Z]/.test(p) },
  { key: 'lower', label: 'A lowercase letter (a-z)', test: (p) => /[a-z]/.test(p) },
  { key: 'number', label: 'A number (0-9)', test: (p) => /[0-9]/.test(p) },
  { key: 'symbol', label: 'A symbol (e.g. ! @ # $ %)', test: (p) => /[^A-Za-z0-9\s]/.test(p) },
]

/** Supabase only sends another recovery email to the same address after 60 s. */
const RESEND_COOLDOWN_S = 60

function friendlyAuthError(msg) {
  if (/after \d+ seconds|rate limit|too many/i.test(msg)) return 'Too many code requests. Please wait a minute and try again.'
  if (/fetch|network/i.test(msg)) return "Couldn't reach the server. Check your connection and try again."
  return msg
}

/**
 * Coach forgot password with an emailed code (Supabase Auth recovery OTP):
 *   1. username or email → Supabase emails a code to the account's address
 *   2. the code is checked (verifyOtp type "recovery"), which signs the coach in
 *   3. new password → saved in Auth and in tbl_coaches' password copy, then signed out
 * The Supabase "Reset Password" email template must show {{ .Token }} for the code to appear.
 */
function ForgotPassword({ onBack }) {
  const [step, setStep] = useState(1)
  const [identifier, setIdentifier] = useState('')
  const [email, setEmail] = useState(null)
  const [code, setCode] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [cooldown, setCooldown] = useState(0)
  const [loading, setLoading] = useState(false)
  const [message, setMessage] = useState(null) // { type: 'success' | 'error', text }

  // Signed in by the code but left before saving a password: don't stay signed in
  const signedInByCode = useRef(false)
  useEffect(() => () => {
    if (signedInByCode.current) supabase.auth.signOut().catch(() => {})
  }, [])

  useEffect(() => {
    document.title = 'SmartLit | Reset password'
  }, [])

  useEffect(() => {
    if (cooldown <= 0) return
    const t = setTimeout(() => setCooldown((s) => s - 1), 1000)
    return () => clearTimeout(t)
  }, [cooldown])

  const sendCode = async (to) => {
    const { error } = await supabase.auth.resetPasswordForEmail(to)
    if (error) throw new Error(friendlyAuthError(error.message))
    setCooldown(RESEND_COOLDOWN_S)
  }

  const handleSendCode = async (e) => {
    e.preventDefault()
    const input = identifier.trim()
    if (!input) return
    setLoading(true)
    setMessage(null)
    try {
      const { data: exists, error: existsError } = await supabase.rpc('sa_account_exists', {
        p_role: 'coach',
        p_login: input,
      })
      if (existsError) {
        setMessage({ type: 'error', text: "Couldn't reach the server. Check your connection and try again." })
        return
      }
      if (exists !== true) {
        setMessage({ type: 'error', text: 'No coach account found with that username or email.' })
        return
      }
      let to = input.includes('@') ? input : null
      if (!to) {
        const { data: resolved } = await supabase.rpc('login_email_for_username', {
          p_username: input,
          p_role: 'coach',
        })
        to = typeof resolved === 'string' && resolved ? resolved : null
      }
      if (!to) {
        setMessage({ type: 'error', text: 'No email address is saved for this username. Please enter your email address instead.' })
        return
      }
      await sendCode(to)
      setEmail(to)
      setCode('')
      setStep(2)
    } catch (err) {
      setMessage({ type: 'error', text: err.message || 'Could not send the code. Please try again.' })
    } finally {
      setLoading(false)
    }
  }

  const handleResend = async () => {
    if (!email || cooldown > 0) return
    setLoading(true)
    setMessage(null)
    try {
      await sendCode(email)
      setMessage({ type: 'success', text: `A new code was sent to ${maskEmail(email)}.` })
    } catch (err) {
      setMessage({ type: 'error', text: err.message || 'Could not send the code. Please try again.' })
    } finally {
      setLoading(false)
    }
  }

  const handleVerifyCode = async (e) => {
    e.preventDefault()
    const token = code.replace(/\s/g, '')
    if (!/^\d{6,10}$/.test(token)) {
      setMessage({ type: 'error', text: 'Enter the code from the email (numbers only).' })
      return
    }
    setLoading(true)
    setMessage(null)
    try {
      const { data, error } = await supabase.auth.verifyOtp({ email, token, type: 'recovery' })
      if (error || !data?.session) {
        setMessage({
          type: 'error',
          text: error && /expired|invalid/i.test(error.message)
            ? 'That code is wrong or has expired. Check the email or send a new code.'
            : friendlyAuthError(error?.message ?? 'Could not check the code. Please try again.'),
        })
        return
      }
      signedInByCode.current = true
      setStep(3)
    } catch (err) {
      setMessage({ type: 'error', text: err.message || 'Could not check the code. Please try again.' })
    } finally {
      setLoading(false)
    }
  }

  const handleSavePassword = async (e) => {
    e.preventDefault()
    const failed = PASSWORD_RULES.filter((r) => !r.test(password))
    if (failed.length) {
      setMessage({ type: 'error', text: 'Password needs: ' + failed.map((r) => r.label.replace(/^At least /, '')).join(', ') + '.' })
      return
    }
    if (password !== confirmPassword) {
      setMessage({ type: 'error', text: 'Passwords do not match.' })
      return
    }
    setLoading(true)
    setMessage(null)
    try {
      const { error: updateError } = await supabase.auth.updateUser({ password })
      if (updateError) {
        setMessage({
          type: 'error',
          text: /different from the old/i.test(updateError.message)
            ? 'The new password must be different from your old one.'
            : friendlyAuthError(updateError.message),
        })
        return
      }

      // tbl_coaches keeps its own copy, used to repair the Auth login at sign-in;
      // an old copy there would let the old password back in
      const { data: row } = await supabase
        .from('tbl_coaches')
        .select('id')
        .eq('email_hash', await emailHash(email))
        .maybeSingle()
      if (row) {
        const passwordHash = await hashPassword(password)
        const { error: tableError } = await supabase
          .from('tbl_coaches')
          .update({ password: passwordHash, confirmPassword: passwordHash })
          .eq('id', row.id)
        if (tableError) console.warn('Could not update the stored password:', tableError.message)
      }

      await supabase.auth.signOut().catch(() => {})
      signedInByCode.current = false
      setStep(4)
    } catch (err) {
      setMessage({ type: 'error', text: err.message || 'Could not save the password. Please try again.' })
    } finally {
      setLoading(false)
    }
  }

  const startOver = async () => {
    if (signedInByCode.current) {
      await supabase.auth.signOut().catch(() => {})
      signedInByCode.current = false
    }
    setStep(1)
    setCode('')
    setPassword('')
    setConfirmPassword('')
    setMessage(null)
  }

  return (
    <div className="login-page">
      <div className="login-brand-panel">
        <div className="brand-header">
          <div className="brand-logo">
            <img src="/app-icon.png" alt="SmartLit" />
          </div>
          <span className="brand-name">SmartLit</span>
          <span className="brand-subtitle">EVSU ORMOC</span>
        </div>
        <h1 className="brand-tagline">Train smarter, track every session.</h1>
      </div>

      <div className="login-form-panel">
        <div className="login-form-container">
          <div className="form-fade" key={`reset-${step}`}>
            {step === 1 && (
              <>
                <h2 className="login-form-title">Reset your password</h2>
                <p className="login-form-subtitle">
                  Enter your coach username or email. We'll email you a code to confirm it's you.
                </p>
              </>
            )}
            {step === 2 && (
              <>
                <h2 className="login-form-title">Check your email</h2>
                <p className="login-form-subtitle">
                  We sent a code to <strong>{maskEmail(email)}</strong>. Check your spam folder if it isn't in your inbox.
                </p>
              </>
            )}
            {step === 3 && (
              <>
                <h2 className="login-form-title">Create a new password</h2>
                <p className="login-form-subtitle">
                  Email confirmed for <strong>{maskEmail(email)}</strong>.
                </p>
              </>
            )}
            {step === 4 && (
              <>
                <h2 className="login-form-title">Password changed</h2>
                <p className="login-form-subtitle">You can now sign in with your new password.</p>
              </>
            )}

            {message && <div className={`login-message ${message.type}`}>{message.text}</div>}

            {step === 1 && (
              <form onSubmit={handleSendCode}>
                <div className="form-group">
                  <label className="form-label" htmlFor="reset-identifier">Username or Email</label>
                  <input
                    id="reset-identifier"
                    className="form-input"
                    type="text"
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    placeholder="Username or you@evsu.edu.ph"
                    autoComplete="username"
                    autoFocus
                    required
                  />
                </div>
                <button type="submit" className="login-btn" disabled={loading}>
                  <span>{loading ? 'Sending…' : 'Send code'}</span>
                </button>
              </form>
            )}

            {step === 2 && (
              <form onSubmit={handleVerifyCode}>
                <div className="form-group">
                  <label className="form-label" htmlFor="reset-code">Code</label>
                  <input
                    id="reset-code"
                    className="form-input reset-code-input"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={10}
                    value={code}
                    onChange={(e) => setCode(e.target.value.replace(/[^0-9]/g, ''))}
                    placeholder="123456"
                    autoFocus
                    required
                  />
                </div>
                <button type="submit" className="login-btn" disabled={loading}>
                  <span>{loading ? 'Checking…' : 'Verify code'}</span>
                </button>
                <div className="toggle-mode">
                  <button type="button" className="toggle-mode-btn" onClick={handleResend} disabled={loading || cooldown > 0}>
                    {cooldown > 0 ? `Send a new code in ${cooldown}s` : 'Send a new code'}
                  </button>
                  <button type="button" className="toggle-mode-btn" onClick={startOver} disabled={loading}>
                    Use a different account
                  </button>
                </div>
              </form>
            )}

            {step === 3 && (
              <form onSubmit={handleSavePassword}>
                <div className="form-group">
                  <label className="form-label" htmlFor="reset-password">New password</label>
                  <input
                    id="reset-password"
                    className="form-input"
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoComplete="new-password"
                    autoFocus
                    required
                  />
                  <ul className="password-rules">
                    {PASSWORD_RULES.map((r) => (
                      <li key={r.key} className={r.test(password) ? 'ok' : ''}>{r.label}</li>
                    ))}
                  </ul>
                </div>
                <div className="form-group">
                  <label className="form-label" htmlFor="reset-password-confirm">Confirm new password</label>
                  <input
                    id="reset-password-confirm"
                    className="form-input"
                    type="password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    autoComplete="new-password"
                    required
                  />
                </div>
                <button type="submit" className="login-btn" disabled={loading}>
                  <span>{loading ? 'Saving…' : 'Save new password'}</span>
                </button>
                <div className="toggle-mode">
                  <button type="button" className="toggle-mode-btn" onClick={startOver} disabled={loading}>
                    Cancel
                  </button>
                </div>
              </form>
            )}

            {step === 4 && (
              <button type="button" className="login-btn" onClick={onBack}>
                <span>Back to sign in</span>
              </button>
            )}

            {step !== 4 && (
              <div className="toggle-mode">
                <span className="toggle-mode-text">Remembered it?</span>
                <button type="button" className="toggle-mode-btn" onClick={onBack} disabled={loading}>
                  Back to sign in
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

export default ForgotPassword
