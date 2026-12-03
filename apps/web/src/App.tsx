import { useEffect, useState, type FormEvent } from 'react'
import appIcon from './assets/icon-192.png'
import { supabase } from './lib/supabase'
import './App.css'

type AuthMode = 'signin' | 'signup' | 'reset' | 'update-password'
type Feedback = { kind: 'success' | 'error'; message: string } | null
const currentYear = new Date().getFullYear()

const benefits = [
  'Know who is on site, at a glance',
  'Keep every check-in and check-out together',
  'Set a workplace attendance boundary',
]

function App() {
  const [mode, setMode] = useState<AuthMode>('signin')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [feedback, setFeedback] = useState<Feedback>(null)
  const [isSubmitting, setIsSubmitting] = useState(false)

  useEffect(() => {
    if (!supabase) return

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event: string) => {
      if (event === 'PASSWORD_RECOVERY') {
        setMode('update-password')
        setPassword('')
        setFeedback(null)
      }
    })

    return () => subscription.unsubscribe()
  }, [])

  function changeMode(nextMode: AuthMode) {
    setMode(nextMode)
    setFeedback(null)
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setFeedback(null)

    if (!supabase) {
      setFeedback({
        kind: 'error',
        message:
          'Supabase is not configured. Add the project URL and publishable key to apps/web/.env.local.',
      })
      return
    }

    setIsSubmitting(true)

    try {
      const cleanEmail = email.trim()

      if (mode === 'signin') {
        const { error } = await supabase.auth.signInWithPassword({
          email: cleanEmail,
          password,
        })

        if (error) throw error

        setFeedback({
          kind: 'success',
          message:
            'You’re signed in. Your workplace dashboard is the next step.',
        })
      } else if (mode === 'signup') {
        const { data, error } = await supabase.auth.signUp({
          email: cleanEmail,
          password,
          options: { emailRedirectTo: window.location.origin },
        })

        if (error) throw error

        setFeedback({
          kind: 'success',
          message: data.session
            ? 'Your account is ready. You can continue to workplace setup.'
            : 'Check your email to confirm your account, then come back to sign in.',
        })
      } else if (mode === 'reset') {
        const { error } = await supabase.auth.resetPasswordForEmail(cleanEmail, {
          redirectTo: window.location.origin,
        })

        if (error) throw error

        setFeedback({
          kind: 'success',
          message: 'If an account exists for that email, a reset link is on its way.',
        })
      } else {
        const { error } = await supabase.auth.updateUser({ password })

        if (error) throw error

        setMode('signin')
        setPassword('')
        setFeedback({
          kind: 'success',
          message: 'Your password has been updated.',
        })
      }
    } catch (error) {
      setFeedback({
        kind: 'error',
        message:
          error instanceof Error
            ? error.message
            : 'We could not complete that request. Please try again.',
      })
    } finally {
      setIsSubmitting(false)
    }
  }

  const isReset = mode === 'reset'
  const isSignUp = mode === 'signup'
  const isUpdatingPassword = mode === 'update-password'
  const title = isReset
    ? 'Reset your password'
    : isUpdatingPassword
      ? 'Choose a new password'
      : isSignUp
        ? 'Create your account'
        : 'Welcome back'
  const description = isReset
    ? 'We’ll email you a secure link to get back into your account.'
    : isUpdatingPassword
      ? 'Create a new password for your AttendSys account.'
      : isSignUp
        ? 'Start bringing your team’s attendance into one place.'
        : 'Sign in to manage your workplace attendance.'
  const submitLabel = isSubmitting
    ? isReset
      ? 'Sending link…'
      : isUpdatingPassword
        ? 'Updating password…'
        : isSignUp
          ? 'Creating account…'
          : 'Signing in…'
    : isReset
      ? 'Send reset link'
      : isUpdatingPassword
        ? 'Update password'
        : isSignUp
          ? 'Create account'
          : 'Sign in'

  return (
    <main className="landing">
      <section className="story-panel" aria-labelledby="landing-title">
        <header className="site-header">
          <a className="brand" href="#" aria-label="AttendSys home">
            <span className="brand-mark">
              <img src={appIcon} alt="" />
            </span>
            <span className="brand-name">Attend<span>Sys</span></span>
          </a>
          <span className="header-note">Workforce, in sync</span>
        </header>

        <div className="story-content">
          <div className="eyebrow">
            <span className="eyebrow-dot" />
            SIMPLE, CLEAR ATTENDANCE
          </div>
          <h1 id="landing-title">
            Every shift starts
            <br />
            <span>with showing up.</span>
          </h1>
          <p className="story-description">
            Set up your workplace, bring your team on board, and see every
            check-in and check-out in one calm, clear dashboard.
          </p>

          <ul className="benefit-list">
            {benefits.map((benefit) => (
              <li key={benefit}>
                <span className="check-icon" aria-hidden="true">
                  <svg viewBox="0 0 16 16" focusable="false">
                    <path d="m3.5 8.2 2.8 2.7 6.2-6.1" />
                  </svg>
                </span>
                {benefit}
              </li>
            ))}
          </ul>

          <div className="attendance-preview" aria-label="Attendance dashboard preview">
            <div className="preview-heading">
              <div>
                <span className="preview-kicker">WORKPLACE OVERVIEW</span>
                <strong>Today at a glance</strong>
              </div>
              <span className="live-pill"><i /> Live</span>
            </div>
            <div className="preview-stats">
              <div className="preview-stat">
                <span className="stat-icon stat-icon-green">
                  <svg viewBox="0 0 20 20" aria-hidden="true">
                    <path d="M10 3v7l4 2" />
                    <circle cx="10" cy="10" r="7" />
                  </svg>
                </span>
                <span><strong>Check-ins</strong><small>Recorded as they happen</small></span>
                <span className="stat-arrow" aria-hidden="true">↗</span>
              </div>
              <div className="preview-stat">
                <span className="stat-icon stat-icon-blue">
                  <svg viewBox="0 0 20 20" aria-hidden="true">
                    <path d="M10 17s5-4.4 5-9a5 5 0 0 0-10 0c0 4.6 5 9 5 9Z" />
                    <circle cx="10" cy="8" r="1.7" />
                  </svg>
                </span>
                <span><strong>Workplace pin</strong><small>Location-based attendance</small></span>
                <span className="stat-arrow" aria-hidden="true">↗</span>
              </div>
            </div>
            <div className="preview-footer">
              <span className="avatar-stack" aria-hidden="true">
                <i>J</i><i>A</i><i>M</i><i>+</i>
              </span>
              <span>Your whole team, one view</span>
              <span className="preview-dot" />
            </div>
          </div>
        </div>

        <footer className="story-footer">
          <span>Built for teams that keep the day moving.</span>
          <span className="footer-status"><i /> Attendance made simple</span>
        </footer>
      </section>

      <section className="auth-panel" aria-labelledby="auth-title">
        <div className="auth-topline">
          <span className="secure-label">
            <svg viewBox="0 0 18 18" aria-hidden="true">
              <rect x="3.5" y="7.5" width="11" height="8" rx="2" />
              <path d="M6 7.5V5.8a3 3 0 0 1 6 0v1.7" />
              <path d="M9 10.5v2" />
            </svg>
            Secure access
          </span>
          <span className="auth-help">Need a hand? <a href="mailto:support@attendsys.app">Contact us</a></span>
        </div>

        <div className="auth-card">
          <div className="mobile-brand">
            <span className="brand-mark">
              <img src={appIcon} alt="" />
            </span>
            <span className="brand-name">Attend<span>Sys</span></span>
          </div>
          <div className="card-heading">
            <span className="card-kicker">{isSignUp ? 'GET STARTED' : isReset || isUpdatingPassword ? 'ACCOUNT RECOVERY' : 'YOUR WORKSPACE AWAITS'}</span>
            <h2 id="auth-title">{title}</h2>
            <p>{description}</p>
          </div>

          <form className="auth-form" onSubmit={handleSubmit}>
            {!isUpdatingPassword && (
              <>
                <label htmlFor="email">Email address</label>
                <div className="input-wrap">
                  <svg viewBox="0 0 20 20" aria-hidden="true">
                    <rect x="2.8" y="4.3" width="14.4" height="11.4" rx="2" />
                    <path d="m4 6 6 4.5L16 6" />
                  </svg>
                  <input
                    autoComplete="email"
                    id="email"
                    name="email"
                    onChange={(event) => setEmail(event.target.value)}
                    placeholder="you@company.com"
                    required
                    type="email"
                    value={email}
                  />
                </div>
              </>
            )}

            {!isReset && (
              <>
                <div className="password-label">
                  <label htmlFor="password">{isUpdatingPassword ? 'New password' : 'Password'}</label>
                  {mode === 'signin' && (
                    <button className="text-button" onClick={() => changeMode('reset')} type="button">
                      Forgot password?
                    </button>
                  )}
                </div>
                <div className="input-wrap">
                  <svg viewBox="0 0 20 20" aria-hidden="true">
                    <rect x="3.5" y="8.5" width="13" height="9" rx="2" />
                    <path d="M6.5 8.5V6a3.5 3.5 0 0 1 7 0v2.5M10 12v2" />
                  </svg>
                  <input
                    autoComplete={isSignUp || isUpdatingPassword ? 'new-password' : 'current-password'}
                    id="password"
                    minLength={8}
                    name="password"
                    onChange={(event) => setPassword(event.target.value)}
                    placeholder={isSignUp || isUpdatingPassword ? 'At least 8 characters' : 'Enter your password'}
                    required
                    type="password"
                    value={password}
                  />
                </div>
              </>
            )}

            {feedback && (
              <p className={`form-feedback ${feedback.kind}`} role="status">
                {feedback.message}
              </p>
            )}

            <button className="submit-button" disabled={isSubmitting} type="submit">
              <span>{submitLabel}</span>
              {!isSubmitting && !isReset && (
                <svg viewBox="0 0 20 20" aria-hidden="true">
                  <path d="M4 10h11m-4-4 4 4-4 4" />
                </svg>
              )}
            </button>
          </form>

          <div className="auth-switch">
            {isReset ? (
              <button className="text-button" onClick={() => changeMode('signin')} type="button">
                Back to sign in
              </button>
            ) : isSignUp ? (
              <span>Already have an account? <button className="text-button" onClick={() => changeMode('signin')} type="button">Sign in</button></span>
            ) : isUpdatingPassword ? (
              <button className="text-button" onClick={() => changeMode('signin')} type="button">
                Back to sign in
              </button>
            ) : (
              <span>New to AttendSys? <button className="text-button" onClick={() => changeMode('signup')} type="button">Create an account</button></span>
            )}
          </div>

          <p className="auth-note">
            Employees: sign up with the email your manager added to the workplace.
          </p>
        </div>

        <div className="auth-bottomline">
          <span>© {currentYear} AttendSys</span>
          <span><i /> Your attendance data stays protected</span>
        </div>
      </section>
    </main>
  )
}

export default App
