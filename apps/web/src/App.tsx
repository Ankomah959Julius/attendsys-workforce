import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { Session } from '@supabase/supabase-js'
import appIcon from './assets/icon-192.png'
import { supabase } from './lib/supabase'
import './App.css'

type AuthMode = 'signin' | 'signup' | 'reset' | 'update-password'
type Feedback = { kind: 'success' | 'error'; message: string } | null
type AuthDestination =
  | { status: 'checking' }
  | { status: 'signed-out' }
  | { status: 'manager-setup'; email: string; userId: string }
  | { status: 'manager-dashboard'; email: string; workplaceName: string }
  | { status: 'employee'; email: string; workplaceName: string }
  | { status: 'error'; message: string }

const currentYear = new Date().getFullYear()

const benefits = [
  'Know who is on site, at a glance',
  'Keep every check-in and check-out together',
  'Set a workplace attendance boundary',
]

async function resolveAuthDestination(user: {
  id: string
  email?: string | null
}): Promise<AuthDestination> {
  if (!supabase) {
    return { status: 'signed-out' }
  }

  const { data: managedWorkplace, error: workplaceError } = await supabase
    .from('workplaces')
    .select('name')
    .eq('manager_user_id', user.id)
    .maybeSingle()

  if (workplaceError) throw workplaceError

  if (managedWorkplace) {
    return {
      status: 'manager-dashboard',
      email: user.email ?? '',
      workplaceName: managedWorkplace.name,
    }
  }

  const { data: employee, error: employeeError } = await supabase
    .from('employees')
    .select('workplace_id')
    .eq('auth_user_id', user.id)
    .maybeSingle()

  if (employeeError) throw employeeError

  let employeeWorkplaceId = employee?.workplace_id

  if (!employeeWorkplaceId) {
    const { data: linkedEmployeeId, error: linkError } =
      await supabase.rpc('link_employee_account')

    if (linkError?.code === 'P0002') {
      return {
        status: 'manager-setup',
        email: user.email ?? '',
        userId: user.id,
      }
    }

    if (linkError) throw linkError

    const { data: linkedEmployee, error: linkedEmployeeError } = await supabase
      .from('employees')
      .select('workplace_id')
      .eq('id', linkedEmployeeId)
      .maybeSingle()

    if (linkedEmployeeError) throw linkedEmployeeError
    employeeWorkplaceId = linkedEmployee?.workplace_id
  }

  if (!employeeWorkplaceId) {
    return {
      status: 'error',
      message: 'Your account is not linked to a workplace yet. Ask your manager to check your employee record.',
    }
  }

  const { data: employeeWorkplace, error: employeeWorkplaceError } =
    await supabase
      .from('workplaces')
      .select('name')
      .eq('id', employeeWorkplaceId)
      .maybeSingle()

  if (employeeWorkplaceError) throw employeeWorkplaceError

  return {
    status: 'employee',
    email: user.email ?? '',
    workplaceName: employeeWorkplace?.name ?? 'Your workplace',
  }
}

function App() {
  const [mode, setMode] = useState<AuthMode>('signin')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [feedback, setFeedback] = useState<Feedback>(null)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [destination, setDestination] = useState<AuthDestination>({
    status: supabase ? 'checking' : 'signed-out',
  })
  const [isSigningOut, setIsSigningOut] = useState(false)
  const authResolutionId = useRef(0)
  const isPasswordRecovery = useRef(false)

  useEffect(() => {
    if (!supabase) return

    let active = true

    async function syncSession(session: Session | null) {
      const resolutionId = ++authResolutionId.current

      if (!session) {
        isPasswordRecovery.current = false
        setDestination({ status: 'signed-out' })
        return
      }

      if (isPasswordRecovery.current) {
        setDestination({ status: 'signed-out' })
        return
      }

      setDestination({ status: 'checking' })

      try {
        const nextDestination = await resolveAuthDestination(session.user)
        if (active && resolutionId === authResolutionId.current) {
          setDestination(nextDestination)
        }
      } catch (error) {
        if (active && resolutionId === authResolutionId.current) {
          setDestination({
            status: 'error',
            message:
              error instanceof Error
                ? error.message
                : 'We could not load your workspace. Please try again.',
          })
        }
      }
    }

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY') {
        isPasswordRecovery.current = true
        setMode('update-password')
        setPassword('')
        setFeedback(null)
        setDestination({ status: 'signed-out' })
        return
      }

      window.setTimeout(() => {
        void syncSession(session)
      }, 0)
    })

    void supabase.auth
      .getSession()
      .then(({ data, error }) => {
        if (error) throw error
        void syncSession(data.session)
      })
      .catch((error: unknown) => {
        if (active && authResolutionId.current === 0) {
          setDestination({
            status: 'error',
            message:
              error instanceof Error
                ? error.message
                : 'We could not restore your sign-in session.',
          })
        }
      })

    return () => {
      active = false
      subscription.unsubscribe()
    }
  }, [])

  async function handleSignOut() {
    if (!supabase) return

    setIsSigningOut(true)
    try {
      const { error } = await supabase.auth.signOut()
      if (error) throw error

      setMode('signin')
      setFeedback(null)
      setDestination({ status: 'signed-out' })
    } catch (error) {
      setDestination({
        status: 'error',
        message:
          error instanceof Error ? error.message : 'We could not sign you out.',
      })
    } finally {
      setIsSigningOut(false)
    }
  }

  if (destination.status === 'checking') {
    return (
      <RouteScreen
        eyebrow="LOADING"
        title="Loading your workspace"
        description="Checking your sign-in and workplace access."
      />
    )
  }

  if (destination.status === 'manager-setup') {
    return (
      <ManagerOnboarding
        email={destination.email}
        userId={destination.userId}
        onSignOut={handleSignOut}
        signingOut={isSigningOut}
        onComplete={(workplaceName) =>
          setDestination({
            status: 'manager-dashboard',
            email: destination.email,
            workplaceName,
          })
        }
      />
    )
  }

  if (destination.status === 'manager-dashboard') {
    return (
      <RouteScreen
        email={destination.email}
        onSignOut={handleSignOut}
        signingOut={isSigningOut}
        eyebrow="MANAGER WORKSPACE"
        title={`Welcome to ${destination.workplaceName}`}
        description="Your workplace is set up. The attendance dashboard is the next part we’re building."
      />
    )
  }

  if (destination.status === 'employee') {
    return (
      <RouteScreen
        email={destination.email}
        onSignOut={handleSignOut}
        signingOut={isSigningOut}
        eyebrow="EMPLOYEE ACCESS"
        title={destination.workplaceName}
        description="Your account is linked to this workplace. Employee attendance screens are coming next."
      />
    )
  }

  if (destination.status === 'error') {
    return (
      <RouteScreen
        onSignOut={handleSignOut}
        signingOut={isSigningOut}
        eyebrow="WORKSPACE ACCESS"
        title="We couldn’t load your workspace"
        description={destination.message}
      />
    )
  }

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
        isPasswordRecovery.current = false
        const { error } = await supabase.auth.updateUser({ password })

        if (error) {
          isPasswordRecovery.current = true
          throw error
        }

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

type WorkplacePin = {
  latitude: number
  longitude: number
  accuracy: number
}

type ManagerOnboardingProps = {
  email: string
  userId: string
  onSignOut: () => void
  signingOut: boolean
  onComplete: (workplaceName: string) => void
}

function ManagerOnboarding({
  email,
  userId,
  onSignOut,
  signingOut,
  onComplete,
}: ManagerOnboardingProps) {
  const [showForm, setShowForm] = useState(false)
  const [name, setName] = useState('')
  const [address, setAddress] = useState('')
  const [radius, setRadius] = useState('')
  const [pin, setPin] = useState<WorkplacePin | null>(null)
  const [locationNotice, setLocationNotice] = useState<Feedback>(null)
  const [formFeedback, setFormFeedback] = useState<Feedback>(null)
  const [isLocating, setIsLocating] = useState(false)
  const [isSaving, setIsSaving] = useState(false)

  function captureWorkplaceLocation() {
    setLocationNotice(null)

    if (!navigator.geolocation) {
      setLocationNotice({
        kind: 'error',
        message: 'Location is not available in this browser.',
      })
      return
    }

    setIsLocating(true)
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        setPin({
          latitude: coords.latitude,
          longitude: coords.longitude,
          accuracy: coords.accuracy,
        })
        setLocationNotice({
          kind: 'success',
          message: `Location captured. GPS accuracy is about ${Math.round(coords.accuracy)} meters.`,
        })
        setIsLocating(false)
      },
      (error) => {
        const message =
          error.code === error.PERMISSION_DENIED
            ? 'Location permission was denied. Allow location access in your browser and try again.'
            : error.code === error.TIMEOUT
              ? 'We could not get a location in time. Move to an area with a clearer GPS signal and try again.'
              : 'We could not get your location. Check your device location settings and try again.'

        setLocationNotice({ kind: 'error', message })
        setIsLocating(false)
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 },
    )
  }

  async function saveWorkplace(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setFormFeedback(null)

    const cleanName = name.trim()
    const radiusMeters = Number(radius)

    if (!cleanName) {
      setFormFeedback({ kind: 'error', message: 'Enter a workplace name.' })
      return
    }

    if (!pin) {
      setFormFeedback({
        kind: 'error',
        message: 'Capture the workplace location before continuing.',
      })
      return
    }

    if (!Number.isSafeInteger(radiusMeters) || radiusMeters < 1) {
      setFormFeedback({
        kind: 'error',
        message: 'Enter a whole-number attendance radius of at least 1 meter.',
      })
      return
    }

    if (!supabase) {
      setFormFeedback({
        kind: 'error',
        message: 'Supabase is not configured. Check the local environment settings.',
      })
      return
    }

    setIsSaving(true)

    try {
      const { data, error } = await supabase
        .from('workplaces')
        .insert({
          manager_user_id: userId,
          name: cleanName,
          address: address.trim() || null,
          time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
          latitude: pin.latitude,
          longitude: pin.longitude,
          attendance_radius_meters: radiusMeters,
        })
        .select('name')
        .single()

      if (error) throw error
      onComplete(data.name)
    } catch (error) {
      setFormFeedback({
        kind: 'error',
        message:
          error instanceof Error
            ? error.message
            : 'We could not save your workplace. Please try again.',
      })
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <main className="onboarding-page">
      <header className="route-header">
        <a className="brand" href="/" aria-label="AttendSys home">
          <span className="brand-mark">
            <img src={appIcon} alt="" />
          </span>
          <span className="brand-name">Attend<span>Sys</span></span>
        </a>
        <div className="route-account">
          <span>{email}</span>
          <button disabled={signingOut} onClick={onSignOut} type="button">
            {signingOut ? 'Signing out…' : 'Sign out'}
          </button>
        </div>
      </header>

      {showForm ? (
        <section className="workplace-form-card">
          <button
            className="back-link"
            onClick={() => {
              setShowForm(false)
              setFormFeedback(null)
            }}
            type="button"
          >
            <span aria-hidden="true">←</span> Back
          </button>
          <span className="route-eyebrow"><i /> WORKPLACE SETUP</span>
          <h1>Tell us about your workplace</h1>
          <p className="setup-description">
            Set its location and choose how close employees need to be to mark attendance.
          </p>

          <form className="workplace-form" onSubmit={saveWorkplace}>
            <label htmlFor="workplace-name">Workplace name</label>
            <input
              autoComplete="organization"
              id="workplace-name"
              maxLength={120}
              onChange={(event) => setName(event.target.value)}
              placeholder="e.g. Main Office"
              required
              value={name}
            />

            <label htmlFor="workplace-address">Address <span>Optional</span></label>
            <input
              autoComplete="street-address"
              id="workplace-address"
              maxLength={240}
              onChange={(event) => setAddress(event.target.value)}
              placeholder="Street, city, or a helpful description"
              value={address}
            />

            <div className="location-field-heading">
              <label>Workplace location</label>
              <span>Used to verify attendance distance</span>
            </div>
            <button
              className={`location-button${pin ? ' captured' : ''}`}
              disabled={isLocating}
              onClick={captureWorkplaceLocation}
              type="button"
            >
              <span className="location-button-icon" aria-hidden="true">
                <svg viewBox="0 0 20 20">
                  <path d="M16 8.3c0 4.2-6 9-6 9s-6-4.8-6-9a6 6 0 1 1 12 0Z" />
                  <circle cx="10" cy="8" r="2" />
                </svg>
              </span>
              <span>
                <strong>{isLocating ? 'Getting your location…' : pin ? 'Update workplace pin' : 'Use my current location'}</strong>
                <small>
                  {pin
                    ? `${pin.latitude.toFixed(6)}, ${pin.longitude.toFixed(6)}`
                    : 'Allow browser location access to place the pin'}
                </small>
              </span>
              {!isLocating && <span className="location-action">{pin ? 'Update' : 'Capture'}</span>}
            </button>
            {locationNotice && (
              <p className={`setup-feedback ${locationNotice.kind}`} role="status">
                {locationNotice.message}
              </p>
            )}

            <label htmlFor="attendance-radius">
              Attendance radius <span>meters</span>
            </label>
            <input
              id="attendance-radius"
              inputMode="numeric"
              min="1"
              onChange={(event) => setRadius(event.target.value)}
              placeholder="Enter allowed distance in meters"
              required
              step="1"
              type="number"
              value={radius}
            />
            <p className="field-help">
              Employees can check in or out within this distance of your workplace pin. You can change it later.
            </p>

            {formFeedback && (
              <p className={`setup-feedback ${formFeedback.kind}`} role="status">
                {formFeedback.message}
              </p>
            )}

            <button className="submit-button setup-submit" disabled={isSaving} type="submit">
              {isSaving ? 'Saving workplace…' : 'Save and continue'}
            </button>
          </form>
        </section>
      ) : (
        <section className="onboarding-empty">
          <div className="empty-illustration" aria-hidden="true">
            <div className="illustration-grid" />
            <div className="illustration-pin">
              <img src={appIcon} alt="" />
            </div>
            <div className="illustration-row illustration-row-top">
              <span className="illustration-row-icon">1</span>
              <span className="illustration-row-line" />
              <span className="illustration-row-dot" />
            </div>
            <div className="illustration-row illustration-row-middle">
              <span className="illustration-row-icon">2</span>
              <span className="illustration-row-line" />
              <span className="illustration-row-dot" />
            </div>
            <div className="illustration-row illustration-row-bottom">
              <span className="illustration-row-icon">3</span>
              <span className="illustration-row-line" />
              <span className="illustration-row-dot" />
            </div>
          </div>
          <span className="empty-eyebrow">YOUR WORKPLACE STARTS HERE</span>
          <h1>Set up your workplace</h1>
          <p>
            Add your workplace location and choose the distance employees can be
            from it when they mark attendance.
          </p>
          <button
            className="empty-cta"
            onClick={() => setShowForm(true)}
            type="button"
          >
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <path d="M10 4v12M4 10h12" />
            </svg>
            Set up workplace
          </button>
          <span className="empty-footnote">
            You can update your workplace details and attendance radius later.
          </span>
        </section>
      )}

      <footer className="route-footer">
        <span>© {currentYear} AttendSys</span>
        <span>Workforce, in sync</span>
      </footer>
    </main>
  )
}

type RouteScreenProps = {
  email?: string
  onSignOut?: () => void
  signingOut?: boolean
  eyebrow: string
  title: string
  description: string
}

function RouteScreen({
  email,
  onSignOut,
  signingOut = false,
  eyebrow,
  title,
  description,
}: RouteScreenProps) {
  const isLoading = eyebrow === 'LOADING'
  const isManagerSetup = eyebrow === 'MANAGER SETUP'

  return (
    <main className="route-page">
      <header className="route-header">
        <a className="brand" href="/" aria-label="AttendSys home">
          <span className="brand-mark">
            <img src={appIcon} alt="" />
          </span>
          <span className="brand-name">Attend<span>Sys</span></span>
        </a>
        {email && (
          <div className="route-account">
            <span>{email}</span>
            <button disabled={signingOut} onClick={onSignOut} type="button">
              {signingOut ? 'Signing out…' : 'Sign out'}
            </button>
          </div>
        )}
      </header>

      <section className="route-card" aria-live="polite">
        {isLoading ? (
          <span className="route-loader" aria-hidden="true" />
        ) : (
          <span className="route-eyebrow">
            <i />
            {eyebrow}
          </span>
        )}
        <h1>{title}</h1>
        <p>{description}</p>
        {isManagerSetup && (
          <div className="setup-next">
            <span className="setup-pin" aria-hidden="true">
              <svg viewBox="0 0 20 20">
                <path d="M16 8.3c0 4.2-6 9-6 9s-6-4.8-6-9a6 6 0 1 1 12 0Z" />
                <circle cx="10" cy="8" r="2" />
              </svg>
            </span>
            <span>
              <strong>Next: workplace details</strong>
              <small>Add a workplace name, pin its location, and choose the check-in radius.</small>
            </span>
          </div>
        )}
        {!isLoading && !email && onSignOut && (
          <button className="route-signout" disabled={signingOut} onClick={onSignOut} type="button">
            {signingOut ? 'Signing out…' : 'Sign out'}
          </button>
        )}
      </section>

      <footer className="route-footer">
        <span>© {currentYear} AttendSys</span>
        <span>Workforce, in sync</span>
      </footer>
    </main>
  )
}

export default App
