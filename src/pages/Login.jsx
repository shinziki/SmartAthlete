import { useState } from 'react'
import { supabase } from '../supabaseClient'
import { emailHash, hashPassword, verifyPassword } from '../privacy'
import PasswordInput from './PasswordInput'

function Login({ onToggle, onLogin, onForgot }) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [loading, setLoading] = useState(false)
  const [message, setMessage] = useState(null)   // { type: 'success' | 'error', text: '' }


  const handleSubmit = async (e) => {
    e.preventDefault()
    setLoading(true)
    setMessage(null)

    try {
      const input = username.trim()
      const isEmail = input.includes('@')

      // 1. Is there a coach account? Asked through a server function: the account tables
      //    don't answer signed-out users (supabase_teams_lockdown.sql)
      const { data: exists, error: existsError } = await supabase.rpc('sa_account_exists', {
        p_role: 'coach',
        p_login: input,
      })
      if (existsError) {
        console.error('Account check error:', existsError.message)
        setMessage({ type: 'error', text: "Couldn't reach the server. Check your connection and try again." })
        return
      }
      if (exists !== true) {
        setMessage({
          type: 'error',
          text: isEmail
            ? 'No coach account found with that email address.'
            : 'Username not found. Please check your username or use your email address.',
        })
        return
      }

      // 2. The table only has a masked email; Supabase Auth needs the real one
      let emailToUse = isEmail ? input : null
      if (!emailToUse) {
        const { data: resolved } = await supabase.rpc('login_email_for_username', {
          p_username: input,
          p_role: 'coach',
        })
        emailToUse = typeof resolved === 'string' && resolved ? resolved : null
      }
      if (!emailToUse) {
        setMessage({ type: 'error', text: 'Could not sign in with your username. Please use your email address.' })
        return
      }

      // 3. Sign in. If Auth refuses, sa_sync_auth_login checks the password against the
      //    account table and repairs the Auth login (supabase_login_sync.sql), then retry.
      let { data: authData, error: authError } = await supabase.auth.signInWithPassword({
        email: emailToUse,
        password,
      })
      if (authError) {
        const { data: synced } = await supabase.rpc('sa_sync_auth_login', {
          p_role: 'coach',
          p_login: input,
          p_password: password,
        })
        if (synced === true) {
          ;({ data: authData, error: authError } = await supabase.auth.signInWithPassword({
            email: emailToUse,
            password,
          }))
        }
      }
      if (authError) {
        setMessage({
          type: 'error',
          text: /invalid login credentials/i.test(authError.message)
            ? 'Invalid username/email or password.'
            : authError.message,
        })
        return
      }

      // 4. The coach's own row, readable now that they are signed in
      const { data: profile, error: profileError } = await supabase
        .from('tbl_coaches')
        .select('*')
        .eq('email_hash', await emailHash(emailToUse))
        .maybeSingle()
      if (!profile) {
        if (profileError) console.error('Profile lookup error:', profileError.message)
        await supabase.auth.signOut()
        setMessage({ type: 'error', text: 'This login is not a coach account.' })
        return
      }

      // Keep the table's password copy current (used to repair the Auth login later)
      const check = await verifyPassword(password, profile.password)
      if (!check.ok || check.needsUpgrade) {
        const passwordHash = await hashPassword(password)
        await supabase
          .from('tbl_coaches')
          .update({ password: passwordHash, confirmPassword: passwordHash })
          .eq('id', profile.id)
      }
      const meta = authData?.user?.user_metadata ?? {}

      setMessage({ type: 'success', text: 'Successfully signed in!' })
      // Real names come from Auth; the table only holds masked ones
      onLogin?.({
        email: emailToUse || profile.email,
        emailHash: profile.email_hash,
        role: 'Coach',
        firstName: meta.firstName || profile.firstName,
        middleName: meta.middleName || profile.middleName,
        lastName: meta.lastName || profile.lastName,
        username: profile.username,
        birthdate: profile.birthdate,
        gender: profile.gender,
      })
    } catch (err) {
      console.error('Login error:', err)
      setMessage({
        type: 'error',
        text: err.message || 'An unexpected error occurred. Please try again.',
      })
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="login-page">
      {/* Left Branding Panel */}
      <div className="login-brand-panel">
        <div className="brand-header">
          <div className="brand-logo">
            <img src="/app-icon.png" alt="SmartLit" />
          </div>
          <span className="brand-name">SmartLit</span>
          <span className="brand-subtitle">EVSU ORMOC</span>
        </div>

        <h1 className="brand-tagline">
          Train smarter, track every session.
        </h1>
      </div>

      {/* Right Form Panel */}
      <div className="login-form-panel">
        <div className="login-form-container">
          <div className="form-fade" key="signin">
            <h2 className="login-form-title">Sign in</h2>
            <p className="login-form-subtitle">
              Use your EVSU Ormoc account
            </p>

            {message && (
              <div className={`login-message ${message.type}`}>
                {message.text}
              </div>
            )}

            <form onSubmit={handleSubmit}>
              <div className="form-group">
                <label className="form-label" htmlFor="username-input">
                  Username or Email
                </label>
                <input
                  id="username-input"
                  className="form-input"
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="Username or you@evsu.edu.ph"
                  autoComplete="username"
                  required
                />
              </div>

              <div className="form-group">
                <label className="form-label" htmlFor="password-input">
                  Password
                </label>
                <PasswordInput
                  id="password-input"
                  className="form-input"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  autoComplete="current-password"
                  required
                />
                <div className="forgot-password-row">
                  <button type="button" className="toggle-mode-btn" onClick={onForgot} id="forgot-password-btn">
                    Forgot password?
                  </button>
                </div>
              </div>

              <button type="submit" className="login-btn" id="sign-in-btn" disabled={loading}>
                <span>{loading ? 'Signing in…' : 'Sign in'}</span>
              </button>
            </form>

            <div className="toggle-mode">
              <span className="toggle-mode-text">
                Don't have an account?
              </span>
              <button
                type="button"
                className="toggle-mode-btn"
                onClick={onToggle}
                id="toggle-mode-btn"
              >
                Create account
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Help Button */}
      <button className="help-btn" id="help-btn" aria-label="Help">
        ?
      </button>
    </div>
  )
}

export default Login
