import { useEffect, useState, type CSSProperties } from 'react'
import { SITES } from '../shared/inventory.js'
import { addDays, defaultRange, parseRange, utcDay } from '../shared/range.js'
import type { VisitorReport } from '../shared/visitors.js'
import Dashboard from './Dashboard'

type Session = {
  configured: boolean
  authenticated: boolean
  email: string | null
  preview: 'off' | 'demo' | 'empty'
}

type Theme = 'dark' | 'light'

const FLASH: Record<string, string> = {
  denied: 'That Google account cannot open this admin. Use the owner account.',
  expired: 'That sign-in attempt expired. Start it again.',
  failed: 'Google did not complete sign-in. Nothing was granted.',
  unconfigured: 'Google sign-in is not configured on this server yet.',
}

function SunIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
    </svg>
  )
}

function MoonIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
    </svg>
  )
}

function Mark() {
  return (
    <span className="grid h-8 w-8 place-items-center rounded-full bg-g-blue p-[2px]" aria-hidden="true">
      <span className="grid h-full w-full place-items-center rounded-full bg-white text-sm font-bold text-g-blue dark:bg-night">
        N
      </span>
    </span>
  )
}

const siteChoices = [{ id: 'all', label: 'All', color: '#4285F4' }, ...SITES.map((site) => ({
  id: site.id, label: site.id === 'gnarly' ? site.label : site.short, color: site.color,
}))]

export default function App() {
  const [theme, setTheme] = useState<Theme>(() => (document.documentElement.classList.contains('dark') ? 'dark' : 'light'))
  const [session, setSession] = useState<Session | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [flash] = useState(() => FLASH[new URLSearchParams(window.location.search).get('auth') ?? ''] ?? null)
  const [search, setSearch] = useState(() => window.location.search)
  const params = new URLSearchParams(search)
  const today = utcDay(new Date())
  const site = params.get('site') || 'naijei'
  const siteLabel = site === 'all' ? 'all sites' : SITES.find((item) => item.id === site)?.label ?? site
  const parsed = parseRange(params.get('from') ?? undefined, params.get('to') ?? undefined, new Date())
  const range = 'error' in parsed ? defaultRange(new Date()) : parsed
  const rangeError = 'error' in parsed ? parsed.error : null
  const query = rangeError ? null : new URLSearchParams({ site, ...range }).toString()
  const [result, setResult] = useState<{ query: string; report: VisitorReport } | null>(null)
  const signedIn = Boolean(session?.authenticated)
  const preview = session?.preview ?? 'off'
  const showDashboard = signedIn || preview !== 'off'

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    if (params.has('auth')) {
      params.delete('auth')
      window.history.replaceState(null, '', `${window.location.pathname}${params.size ? `?${params}` : ''}`)
      setSearch(window.location.search)
    }
    const onPop = () => setSearch(window.location.search)
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark')
    try {
      localStorage.setItem('theme', theme)
    } catch {
      /* The theme still applies for this visit. */
    }
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#1F1F1F' : '#ffffff')
  }, [theme])

  useEffect(() => {
    const controller = new AbortController()
    async function loadSession() {
      const response = await fetch('/api/session', { headers: { accept: 'application/json' }, signal: controller.signal })
      if (!response.ok) throw new Error('The admin service did not answer.')
      const nextSession: Session = await response.json()
      if (!controller.signal.aborted) setSession(nextSession)
    }
    void loadSession().catch(() => {
      if (!controller.signal.aborted) setMessage('The admin service did not answer.')
    })
    return () => controller.abort()
  }, [])

  useEffect(() => {
    if (!showDashboard || query === null) return
    const controller = new AbortController()
    async function loadVisitors(query: string) {
      const response = await fetch(`/api/goatcounter?${query}`, { signal: controller.signal })
      if (response.status === 401 && !controller.signal.aborted) {
        setSession((current) => current && { ...current, authenticated: false, preview: 'off' })
        setResult(null)
        return
      }
      if (!response.ok) throw new Error('Visitor counts unavailable')
      const report: VisitorReport = await response.json()
      if (!controller.signal.aborted) setResult({ query, report })
    }
    void loadVisitors(query).catch(() => {
      if (!controller.signal.aborted) setResult({ query, report: { status: 'unavailable' } })
    })
    return () => controller.abort()
  }, [query, showDashboard])

  function queryHref(mutate: (next: URLSearchParams) => void) {
    const next = new URLSearchParams(search)
    next.delete('auth')
    mutate(next)
    return `${window.location.pathname}${next.size ? `?${next}` : ''}`
  }

  function navigate(href: string) {
    if (href === `${window.location.pathname}${window.location.search}`) return
    window.history.pushState(null, '', href)
    setSearch(window.location.search)
  }

  async function signOut() {
    const response = await fetch('/auth/logout', { method: 'POST' })
    if (response.ok || response.status === 204) {
      window.location.assign('/')
      return
    }
    setMessage('Sign-out did not complete. Refresh and try again.')
  }

  return (
    <div className="relative min-h-screen">
      {!showDashboard && <div className="page-grid pointer-events-none fixed inset-x-0 top-0 h-[28rem]" aria-hidden="true" />}
      <a href="#content" className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[60] focus:rounded-full focus:bg-white focus:px-4 focus:py-2 dark:focus:bg-night-raised">
        Skip to content
      </a>
      <header className="analytics-header" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
        <div className="analytics-shell analytics-header-inner">
          <a href="/" className="flex shrink-0 items-center gap-3 rounded-full font-medium">
            <Mark />
            <span>Analytics</span>
          </a>
          {showDashboard && (
            <nav className="analytics-sites" aria-label="Site">
              {siteChoices.map((choice) => {
                const href = queryHref((next) => next.set('site', choice.id))
                return (
                  <a key={choice.id} href={href} aria-current={site === choice.id ? 'page' : undefined}
                    style={{ '--site-color': choice.color } as CSSProperties}
                    onClick={(event) => {
                      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                      event.preventDefault()
                      navigate(href)
                    }}>
                    {choice.label}
                  </a>
                )
              })}
            </nav>
          )}
          <div className="analytics-actions flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => setTheme((current) => (current === 'dark' ? 'light' : 'dark'))}
              className="grid h-10 w-10 place-items-center rounded-full text-ink-soft hover:bg-black/5 dark:text-night-soft dark:hover:bg-white/10"
              aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            >
              {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
            </button>
            {signedIn && (
              <button type="button" className="btn-tonal px-4" onClick={() => void signOut()}>
                Sign out
              </button>
            )}
          </div>
        </div>
      </header>

      <main id="content" className="relative">
        {message && <p className="shell py-6" role="status">{message}</p>}
        {!session && !message && <p className="shell py-16 text-lg" role="status">Loading…</p>}
        {session && !showDashboard && <Login configured={session.configured} flash={flash} />}
        {showDashboard && (
          <Dashboard
            range={range}
            rangeError={rangeError}
            today={today}
            custom={params.has('custom')}
            site={site}
            siteLabel={siteLabel}
            report={result?.query === query ? result.report : null}
            preview={preview}
            onCustom={() => navigate(queryHref((next) => next.set('custom', '1')))}
            onPreset={(days) => navigate(queryHref((next) => {
              next.delete('custom')
              next.set('from', addDays(today, 1 - days))
              next.set('to', today)
            }))}
            onRange={(from, to) => navigate(queryHref((next) => {
              next.set('custom', '1')
              next.set('from', from)
              next.set('to', to)
            }))}
          />
        )}
      </main>
    </div>
  )
}

function Login({ configured, flash }: { configured: boolean; flash: string | null }) {
  return (
    <div className="shell pb-20 pt-14">
      <h1 className="max-w-[12ch] text-[clamp(2.75rem,8vw,4.5rem)] font-medium leading-[1.02] tracking-[-0.035em] text-balance">
        Sign in
      </h1>
      <p className="mt-5 max-w-[42rem] text-xl leading-relaxed text-ink-soft dark:text-night-soft sm:text-2xl">
        Private analytics for naijei.com, gnarlynav.com, flashcards, SQL, and voter.
      </p>
      {flash && (
        <p className="mt-6 max-w-xl text-base text-ink dark:text-night-text" role="status">
          {flash}
        </p>
      )}
      {configured ? (
        <a className="btn-primary mt-8" href="/auth/google">
          Continue with Google
        </a>
      ) : (
        <section className="surface mt-10 max-w-xl p-6 sm:p-8">
          <h2 className="text-2xl font-medium tracking-[-0.03em]">Google sign-in is not configured</h2>
          <p className="mt-3 leading-relaxed text-ink-soft dark:text-night-soft">
            The server will not open a Google prompt, and it will not invent a signed-in session. Add these environment
            variables, then restart.
          </p>
          <ul className="mt-5 space-y-2 font-mono text-sm">
            <li>APP_ORIGIN</li>
            <li>GOOGLE_CLIENT_ID</li>
            <li>GOOGLE_CLIENT_SECRET</li>
            <li>SESSION_SECRET</li>
          </ul>
          <p className="mt-5 text-sm leading-relaxed text-ink-soft dark:text-night-soft">
            The admin README has the Google Cloud steps. This copy has not been signed in against a live Google client.
          </p>
        </section>
      )}
    </div>
  )
}
