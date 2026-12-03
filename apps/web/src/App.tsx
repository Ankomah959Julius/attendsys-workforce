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
  | {
      status: 'manager-dashboard'
      email: string
      workplaceId: string
      workplaceName: string
      timeZone: string
    }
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
    .select('id, name, time_zone')
    .eq('manager_user_id', user.id)
    .maybeSingle()

  if (workplaceError) throw workplaceError

  if (managedWorkplace) {
    return {
      status: 'manager-dashboard',
      email: user.email ?? '',
      workplaceId: managedWorkplace.id,
      workplaceName: managedWorkplace.name,
      timeZone: managedWorkplace.time_zone,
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
        onComplete={(workplace) =>
          setDestination({
            status: 'manager-dashboard',
            email: destination.email,
            workplaceId: workplace.id,
            workplaceName: workplace.name,
            timeZone: workplace.timeZone,
          })
        }
      />
    )
  }

  if (destination.status === 'manager-dashboard') {
    return (
      <ManagerDashboard
        email={destination.email}
        workplaceId={destination.workplaceId}
        workplaceName={destination.workplaceName}
        timeZone={destination.timeZone}
        onSignOut={handleSignOut}
        signingOut={isSigningOut}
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

type DashboardEmployee = {
  id: string
  employee_number: string
  first_name: string
  last_name: string
  employment_status: string
}

type DashboardAttendance = {
  id: string
  employee_id: string
  workplace_id: string
  clock_in_at: string
  clock_out_at: string | null
}

type DashboardFilter = 'all' | 'onsite' | 'completed'

type ManagerDashboardProps = {
  email: string
  workplaceId: string
  workplaceName: string
  timeZone: string
  onSignOut: () => void
  signingOut: boolean
}

function getZonedDateParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)

  return {
    year: Number(parts.find((part) => part.type === 'year')?.value),
    month: Number(parts.find((part) => part.type === 'month')?.value),
    day: Number(parts.find((part) => part.type === 'day')?.value),
  }
}

function getZonedMidnightUtc(year: number, month: number, day: number, timeZone: string) {
  const targetUtc = Date.UTC(year, month - 1, day)
  let timestamp = targetUtc
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  })

  for (let attempt = 0; attempt < 4; attempt += 1) {
    const parts = formatter.formatToParts(new Date(timestamp))
    const value = (type: string) =>
      Number(parts.find((part) => part.type === type)?.value)
    const representedUtc = Date.UTC(
      value('year'),
      value('month') - 1,
      value('day'),
      value('hour'),
      value('minute'),
      value('second'),
    )
    const adjustment = targetUtc - representedUtc
    timestamp += adjustment
    if (adjustment === 0) break
  }

  return new Date(timestamp)
}

function getZonedDayBounds(timeZone: string) {
  const today = getZonedDateParts(new Date(), timeZone)
  const tomorrow = new Date(Date.UTC(today.year, today.month - 1, today.day + 1))

  return {
    start: getZonedMidnightUtc(today.year, today.month, today.day, timeZone),
    end: getZonedMidnightUtc(
      tomorrow.getUTCFullYear(),
      tomorrow.getUTCMonth() + 1,
      tomorrow.getUTCDate(),
      timeZone,
    ),
  }
}

function ManagerDashboard({
  email,
  workplaceId,
  workplaceName,
  timeZone,
  onSignOut,
  signingOut,
}: ManagerDashboardProps) {
  const [employees, setEmployees] = useState<DashboardEmployee[]>([])
  const [attendance, setAttendance] = useState<DashboardAttendance[]>([])
  const [todayAttendance, setTodayAttendance] = useState<DashboardAttendance[]>([])
  const [todayDate, setTodayDate] = useState<Date | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [filter, setFilter] = useState<DashboardFilter>('all')
  const [search, setSearch] = useState('')
  const [refreshKey, setRefreshKey] = useState(0)
  const [showEmployeeForm, setShowEmployeeForm] = useState(false)
  const [employeeNumber, setEmployeeNumber] = useState('')
  const [employeeFirstName, setEmployeeFirstName] = useState('')
  const [employeeLastName, setEmployeeLastName] = useState('')
  const [employeeEmail, setEmployeeEmail] = useState('')
  const [employeePhone, setEmployeePhone] = useState('')
  const [employeeFeedback, setEmployeeFeedback] = useState<Feedback>(null)
  const [isSavingEmployee, setIsSavingEmployee] = useState(false)

  useEffect(() => {
    let active = true

    async function loadDashboard() {
      if (!supabase) {
        setLoadError('Supabase is not configured. Check the local environment settings.')
        setIsLoading(false)
        return
      }

      setIsLoading(true)
      setLoadError('')
      try {
        const { start, end } = getZonedDayBounds(timeZone)
        const [employeeResult, todayResult, openResult] = await Promise.all([
          supabase
            .from('employees')
            .select('id, employee_number, first_name, last_name, employment_status')
            .eq('workplace_id', workplaceId)
            .order('first_name')
            .order('last_name'),
          supabase
            .from('attendance_records')
            .select('id, employee_id, workplace_id, clock_in_at, clock_out_at')
            .eq('workplace_id', workplaceId)
            .gte('clock_in_at', start.toISOString())
            .lt('clock_in_at', end.toISOString())
            .order('clock_in_at', { ascending: false }),
          supabase
            .from('attendance_records')
            .select('id, employee_id, workplace_id, clock_in_at, clock_out_at')
            .eq('workplace_id', workplaceId)
            .is('clock_out_at', null)
            .order('clock_in_at', { ascending: false }),
        ])

        if (employeeResult.error) throw employeeResult.error
        if (todayResult.error) throw todayResult.error
        if (openResult.error) throw openResult.error
        if (!active) return

        const records = new Map<string, DashboardAttendance>()
        for (const record of [...(todayResult.data ?? []), ...(openResult.data ?? [])]) {
          records.set(record.id, record)
        }

        setEmployees(employeeResult.data ?? [])
        setTodayAttendance(todayResult.data ?? [])
        setAttendance(
          [...records.values()].sort(
            (first, second) =>
              new Date(second.clock_in_at).getTime() -
              new Date(first.clock_in_at).getTime(),
          ),
        )
      } catch (error) {
        if (active) {
          setLoadError(
            error instanceof Error
              ? error.message
              : 'We could not load your attendance data. Please try again.',
          )
        }
      } finally {
        if (active) {
          setTodayDate(new Date())
          setIsLoading(false)
        }
      }
    }

    void loadDashboard()
    return () => {
      active = false
    }
  }, [refreshKey, timeZone, workplaceId])

  async function addEmployee(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setEmployeeFeedback(null)

    if (!supabase) {
      setEmployeeFeedback({
        kind: 'error',
        message: 'Supabase is not configured. Check the local environment settings.',
      })
      return
    }

    setIsSavingEmployee(true)
    try {
      const { error } = await supabase.from('employees').insert({
        workplace_id: workplaceId,
        employee_number: employeeNumber.trim(),
        first_name: employeeFirstName.trim(),
        last_name: employeeLastName.trim(),
        email: employeeEmail.trim().toLowerCase(),
        phone: employeePhone.trim() || null,
        employment_status: 'active',
      })

      if (error) {
        if (error.code === '23505') {
          throw new Error('That employee number or email is already in use.')
        }
        throw error
      }

      setEmployeeNumber('')
      setEmployeeFirstName('')
      setEmployeeLastName('')
      setEmployeeEmail('')
      setEmployeePhone('')
      setEmployeeFeedback(null)
      setShowEmployeeForm(false)
      setRefreshKey((key) => key + 1)
    } catch (error) {
      setEmployeeFeedback({
        kind: 'error',
        message:
          error instanceof Error
            ? error.message
            : 'We could not add this employee. Please try again.',
      })
    } finally {
      setIsSavingEmployee(false)
    }
  }

  const activeEmployees = employees.filter(
    (employee) => employee.employment_status === 'active',
  )
  const onSiteCount = attendance.filter((record) => !record.clock_out_at).length
  const checkedOutCount = todayAttendance.filter((record) => record.clock_out_at).length
  const employeeById = new Map(employees.map((employee) => [employee.id, employee]))
  const visibleAttendance = attendance.filter((record) => {
    if (filter === 'onsite' && record.clock_out_at) return false
    if (filter === 'completed' && !record.clock_out_at) return false

    const employee = employeeById.get(record.employee_id)
    const query = search.trim().toLowerCase()
    return (
      !query ||
      `${employee?.first_name ?? ''} ${employee?.last_name ?? ''} ${employee?.employee_number ?? ''}`
        .toLowerCase()
        .includes(query)
    )
  })
  const initials = email
    .split('@')[0]
    .split(/[._-]/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join('')
  const dateLabel = todayDate
    ? new Intl.DateTimeFormat(undefined, {
        timeZone,
        weekday: 'long',
        month: 'long',
        day: 'numeric',
        year: 'numeric',
      }).format(todayDate)
    : ''
  const filterOptions: { id: DashboardFilter; label: string; count: number }[] = [
    { id: 'all', label: 'All activity', count: attendance.length },
    { id: 'onsite', label: 'On site', count: onSiteCount },
    { id: 'completed', label: 'Checked out', count: checkedOutCount },
  ]

  function formatTime(value: string | null) {
    if (!value) return '—'
    return new Intl.DateTimeFormat(undefined, {
      timeZone,
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date(value))
  }

  function openEmployeeForm() {
    setEmployeeFeedback(null)
    setShowEmployeeForm(true)
  }

  return (
    <main className="dashboard-shell">
      <aside className="dashboard-sidebar">
        <a className="brand dashboard-brand" href="/" aria-label="AttendSys home">
          <span className="brand-mark">
            <img src={appIcon} alt="" />
          </span>
          <span className="brand-name">Attend<span>Sys</span></span>
        </a>

        <div className="sidebar-section-label">WORKSPACE</div>
        <nav className="dashboard-nav" aria-label="Main navigation">
          <button className="dashboard-nav-item selected" type="button" aria-current="page">
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <path d="m3 9 7-6 7 6v7a1 1 0 0 1-1 1h-4v-5H8v5H4a1 1 0 0 1-1-1V9Z" />
            </svg>
            Dashboard
          </button>
          <button
            className="dashboard-nav-item"
            onClick={openEmployeeForm}
            type="button"
          >
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <circle cx="7" cy="7" r="3" />
              <path d="M2.5 17v-1.5A4.5 4.5 0 0 1 7 11h1a4.5 4.5 0 0 1 4.5 4.5V17M14 6h4m-2-2v4" />
            </svg>
            Add employees
          </button>
          <button
            className="dashboard-nav-item"
            onClick={() => document.getElementById('attendance-panel')?.scrollIntoView({ behavior: 'smooth' })}
            type="button"
          >
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <circle cx="10" cy="10" r="7" />
              <path d="M10 6v4l2.5 1.5" />
            </svg>
            Attendance
          </button>
        </nav>

        <div className="sidebar-workplace-card">
          <span className="sidebar-card-label">YOUR WORKPLACE</span>
          <strong>{workplaceName}</strong>
          <span className="workplace-live"><i /> Attendance is ready</span>
        </div>

        <div className="sidebar-user">
          <span className="user-avatar">{initials || 'M'}</span>
          <span className="sidebar-user-info">
            <strong>Manager</strong>
            <small>{email}</small>
          </span>
          <button
            aria-label="Sign out"
            className="sidebar-signout"
            disabled={signingOut}
            onClick={onSignOut}
            title="Sign out"
            type="button"
          >
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <path d="M8 3H4a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h4m4-3 4-4-4-4m4 4H8" />
            </svg>
          </button>
        </div>
      </aside>

      <section className="dashboard-main">
        <header className="dashboard-topbar">
          <div className="dashboard-heading">
            <span className="dashboard-date">{dateLabel}</span>
            <h1>Welcome to {workplaceName} <span aria-hidden="true">👋</span></h1>
            <p>Here’s what’s happening with your team today.</p>
          </div>
          <div className="dashboard-top-actions">
            <span className="dashboard-live"><i /> Attendance overview</span>
            <button className="dashboard-primary-button" onClick={openEmployeeForm} type="button">
              <svg viewBox="0 0 20 20" aria-hidden="true">
                <path d="M10 4v12M4 10h12" />
              </svg>
              Add employee
            </button>
          </div>
        </header>

        <section className="dashboard-stats" aria-label="Today's attendance summary">
          <article className="dashboard-stat-card">
            <span className="stat-icon stat-icon-blue">
              <svg viewBox="0 0 20 20" aria-hidden="true">
                <circle cx="7" cy="7" r="3" />
                <path d="M2 17v-1a5 5 0 0 1 10 0v1m2-8a3 3 0 1 0 0-6m1 9a4 4 0 0 1 3 4v1" />
              </svg>
            </span>
            <span className="stat-label">Active employees</span>
            <strong>{isLoading ? '—' : activeEmployees.length}</strong>
            <small>On your workplace team</small>
          </article>
          <article className="dashboard-stat-card">
            <span className="stat-icon stat-icon-green">
              <svg viewBox="0 0 20 20" aria-hidden="true">
                <path d="M16 8.3c0 4.2-6 9-6 9s-6-4.8-6-9a6 6 0 1 1 12 0Z" />
                <circle cx="10" cy="8" r="2" />
              </svg>
            </span>
            <span className="stat-label">On site now</span>
            <strong>{isLoading ? '—' : onSiteCount}</strong>
            <small>Currently checked in</small>
          </article>
          <article className="dashboard-stat-card">
            <span className="stat-icon stat-icon-violet">
              <svg viewBox="0 0 20 20" aria-hidden="true">
                <path d="M10 3v7l4 2m3-2a7 7 0 1 1-2-5" />
                <path d="M14 3h3v3" />
              </svg>
            </span>
            <span className="stat-label">Checked in today</span>
            <strong>{isLoading ? '—' : todayAttendance.length}</strong>
            <small>Attendance sessions started</small>
          </article>
          <article className="dashboard-stat-card">
            <span className="stat-icon stat-icon-orange">
              <svg viewBox="0 0 20 20" aria-hidden="true">
                <path d="M10 3v7l4 2m3-2a7 7 0 1 1-2-5" />
                <path d="m7 13 2 2 4-5" />
              </svg>
            </span>
            <span className="stat-label">Checked out today</span>
            <strong>{isLoading ? '—' : checkedOutCount}</strong>
            <small>Completed attendance sessions</small>
          </article>
        </section>

        <section className="dashboard-attendance-card" id="attendance-panel">
          <div className="attendance-card-heading">
            <div>
              <span className="panel-kicker">TEAM ACTIVITY</span>
              <h2>Attendance activity</h2>
              <p>Check-in and check-out activity for {dateLabel}.</p>
            </div>
            <button
              className="refresh-button"
              disabled={isLoading}
              onClick={() => setRefreshKey((key) => key + 1)}
              type="button"
            >
              <svg viewBox="0 0 20 20" aria-hidden="true">
                <path d="M16 8a6 6 0 0 0-10-3L4 7m0-4v4h4m-4 5a6 6 0 0 0 10 3l2-2m0 4v-4h-4" />
              </svg>
              Refresh
            </button>
          </div>

          <div className="attendance-toolbar">
            <div className="attendance-filters" aria-label="Filter attendance">
              {filterOptions.map((option) => (
                <button
                  aria-pressed={filter === option.id}
                  className={filter === option.id ? 'active' : ''}
                  key={option.id}
                  onClick={() => setFilter(option.id)}
                  type="button"
                >
                  {option.label}
                  <span>{option.count}</span>
                </button>
              ))}
            </div>
            <label className="attendance-search">
              <svg viewBox="0 0 20 20" aria-hidden="true">
                <circle cx="8.5" cy="8.5" r="5.5" />
                <path d="m13 13 4 4" />
              </svg>
              <input
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search employees..."
                type="search"
                value={search}
              />
            </label>
          </div>

          {loadError && (
            <div className="dashboard-load-error" role="alert">
              <span>{loadError}</span>
              <button onClick={() => setRefreshKey((key) => key + 1)} type="button">
                Try again
              </button>
            </div>
          )}

          <div className="attendance-table-wrap">
            <table className="attendance-table">
              <thead>
                <tr>
                  <th scope="col">EMPLOYEE</th>
                  <th scope="col">CHECK IN</th>
                  <th scope="col">CHECK OUT</th>
                  <th scope="col">STATUS</th>
                </tr>
              </thead>
              <tbody>
                {visibleAttendance.map((record) => {
                  const employee = employeeById.get(record.employee_id)
                  const firstName = employee?.first_name ?? 'Unknown'
                  const lastName = employee?.last_name ?? 'employee'
                  const employeeInitials = `${firstName[0] ?? '?'}${lastName[0] ?? ''}`.toUpperCase()
                  const isOnSite = !record.clock_out_at
                  return (
                    <tr key={record.id}>
                      <td>
                        <div className="employee-cell">
                          <span className="employee-avatar">{employeeInitials}</span>
                          <span className="employee-name">
                            <strong>{firstName} {lastName}</strong>
                            <small>{employee?.employee_number ?? 'Employee record unavailable'}</small>
                          </span>
                        </div>
                      </td>
                      <td>{formatTime(record.clock_in_at)}</td>
                      <td>{formatTime(record.clock_out_at)}</td>
                      <td>
                        <span className={`attendance-status ${isOnSite ? 'status-onsite' : 'status-complete'}`}>
                          <i />
                          {isOnSite ? 'On site' : 'Checked out'}
                        </span>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>

            {!isLoading && !loadError && visibleAttendance.length === 0 && (
              <div className="attendance-empty">
                <span className="attendance-empty-icon">
                  <img src={appIcon} alt="" />
                </span>
                <h3>
                  {search
                    ? 'No matching attendance'
                    : employees.length === 0
                      ? 'Ready to add your first employee?'
                      : filter === 'onsite'
                        ? 'No one is checked in right now'
                        : 'No attendance activity yet'}
                </h3>
                <p>
                  {search
                    ? 'Try another name or employee number.'
                    : employees.length === 0
                      ? 'Add your team to start recording workplace check-ins and check-outs.'
                      : 'Employee check-ins and check-outs will appear here as they happen.'}
                </p>
                {employees.length === 0 && !search && (
                  <button className="dashboard-primary-button" onClick={openEmployeeForm} type="button">
                    <svg viewBox="0 0 20 20" aria-hidden="true">
                      <path d="M10 4v12M4 10h12" />
                    </svg>
                    Add your first employee
                  </button>
                )}
              </div>
            )}

            {isLoading && (
              <div className="attendance-loading" role="status">
                <span className="route-loader" />
                Loading attendance...
              </div>
            )}
          </div>
        </section>

        <footer className="dashboard-footer">
          <span>© {currentYear} AttendSys</span>
          <span>Showing workplace attendance in {timeZone}</span>
        </footer>
      </section>

      {showEmployeeForm && (
        <div
          className="employee-dialog-backdrop"
          onClick={(event) => {
            if (event.target === event.currentTarget) setShowEmployeeForm(false)
          }}
        >
          <section
            aria-labelledby="employee-dialog-title"
            aria-modal="true"
            className="employee-dialog"
            role="dialog"
          >
            <button
              aria-label="Close"
              className="employee-dialog-close"
              onClick={() => setShowEmployeeForm(false)}
              type="button"
            >
              ×
            </button>
            <span className="panel-kicker">BUILD YOUR TEAM</span>
            <h2 id="employee-dialog-title">Add an employee</h2>
            <p>Enter their details. They can sign up using this email address to access attendance.</p>
            <form className="employee-form" onSubmit={addEmployee}>
              <label htmlFor="employee-number">Employee number</label>
              <input
                autoComplete="off"
                id="employee-number"
                onChange={(event) => setEmployeeNumber(event.target.value)}
                required
                value={employeeNumber}
              />
              <div className="employee-name-fields">
                <span>
                  <label htmlFor="employee-first-name">First name</label>
                  <input
                    autoComplete="given-name"
                    id="employee-first-name"
                    onChange={(event) => setEmployeeFirstName(event.target.value)}
                    required
                    value={employeeFirstName}
                  />
                </span>
                <span>
                  <label htmlFor="employee-last-name">Last name</label>
                  <input
                    autoComplete="family-name"
                    id="employee-last-name"
                    onChange={(event) => setEmployeeLastName(event.target.value)}
                    required
                    value={employeeLastName}
                  />
                </span>
              </div>
              <label htmlFor="employee-email">Email address</label>
              <input
                autoComplete="email"
                id="employee-email"
                onChange={(event) => setEmployeeEmail(event.target.value)}
                required
                type="email"
                value={employeeEmail}
              />
              <label htmlFor="employee-phone">Phone <span>Optional</span></label>
              <input
                autoComplete="tel"
                id="employee-phone"
                onChange={(event) => setEmployeePhone(event.target.value)}
                type="tel"
                value={employeePhone}
              />
              {employeeFeedback && (
                <p className={`setup-feedback ${employeeFeedback.kind}`} role="alert">
                  {employeeFeedback.message}
                </p>
              )}
              <div className="employee-form-actions">
                <button
                  className="employee-cancel-button"
                  disabled={isSavingEmployee}
                  onClick={() => setShowEmployeeForm(false)}
                  type="button"
                >
                  Cancel
                </button>
                <button className="dashboard-primary-button" disabled={isSavingEmployee} type="submit">
                  {isSavingEmployee ? 'Adding employee…' : 'Add employee'}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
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
  onComplete: (workplace: {
    id: string
    name: string
    timeZone: string
  }) => void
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
        .select('id, name, time_zone')
        .single()

      if (error) throw error
      onComplete({
        id: data.id,
        name: data.name,
        timeZone: data.time_zone,
      })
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
