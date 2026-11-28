import { useId, useState, type CSSProperties, type ReactNode } from 'react'
import { daysBetween, MAX_RANGE_DAYS } from '../shared/range.js'
import { TRACKING_STARTED, type Ranking, type VisitorError, type VisitorReport } from '../shared/visitors.js'
import Chart from './Chart'

const PRESETS = [7, 28, 90]
const number = new Intl.NumberFormat('en-US')
const date = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' })
const errors: Record<VisitorError, [string, string]> = {
  'not-configured': ['Visitor counts aren’t configured', 'The GoatCounter API token is not set on the server.'],
  unauthorized: ['GoatCounter declined the API token', 'Check that the server token has statistics access for this site.'],
  'rate-limited': ['Visitor counts are paused', 'GoatCounter asked the dashboard to slow down. Visits are still being recorded on the public site. These numbers should be back in a few minutes.'],
  unavailable: ['Visitor counts are temporarily unavailable', 'The dashboard couldn’t load the counts. Try again in a few minutes.'],
}

type Range = { from: string; to: string }
type Props = {
  range: Range
  rangeError: string | null
  today: string
  custom: boolean
  site: string
  siteLabel: string
  report: VisitorReport | null
  preview: 'off' | 'demo' | 'empty'
  onCustom: () => void
  onPreset: (days: number) => void
  onRange: (from: string, to: string) => void
}

export default function Dashboard({ range, rangeError, today, custom, site, siteLabel, report, preview, onCustom, onPreset, onRange }: Props) {
  const days = daysBetween(range.from, range.to) + 1
  const preset = !custom && !rangeError && range.to === today && PRESETS.includes(days) ? days : null
  const dates = date.formatRange(new Date(`${range.from}T00:00:00Z`), new Date(`${range.to}T00:00:00Z`)).replace(/\s+–\s+/g, '–')
  return (
    <div className="analytics-shell analytics-main">
      <div className="analytics-range">
        <div>
          <h1>{preset ? `Last ${preset} days` : 'Custom dates'}</h1>
          <p>People who visited {siteLabel}, {dates} (UTC).</p>
        </div>
        <div className="analytics-presets" role="group" aria-label="Date range">
          {PRESETS.map((days) => (
            <button key={days} type="button" aria-pressed={preset === days} onClick={() => onPreset(days)}>{days} days</button>
          ))}
          <button type="button" aria-pressed={preset === null} onClick={onCustom}>Custom</button>
        </div>
      </div>
      {preset === null && <CustomDates key={`${range.from}/${range.to}`} range={range} today={today} onApply={onRange} />}
      {site === 'all' && <p className="analytics-note mt-4">Counts are added across sites. A person who visits two sites is counted twice.</p>}
      <div className="analytics-report">
        {rangeError ? <Notice title="Choose a valid date range" text={`Use up to ${MAX_RANGE_DAYS} days, ending today or earlier (UTC).`} />
          : <Report report={report} site={site} siteLabel={siteLabel} range={range} days={days} weekly={preset === 7} />}
      </div>
      {report && 'data' in report && report.data.visitors > 0 && (
        <footer className="analytics-note mt-6">Private analytics for your sites. Counts come from GoatCounter.</footer>
      )}
      {preview !== 'off' && <p className="analytics-demo" role="status">{preview === 'empty' ? 'Empty preview' : 'Demo data'} · local fixture</p>}
    </div>
  )
}

function CustomDates({ range, today, onApply }: { range: Range; today: string; onApply: Props['onRange'] }) {
  const [from, setFrom] = useState(range.from)
  const [to, setTo] = useState(range.to)
  return (
    <form className="analytics-dates" onSubmit={(event) => { event.preventDefault(); onApply(from, to) }}>
      <label>From <input type="date" required max={to || today} value={from} onChange={(event) => setFrom(event.target.value)} /></label>
      <label>To <input type="date" required min={from || undefined} max={today} value={to} onChange={(event) => setTo(event.target.value)} /></label>
      <button type="submit" className="btn-tonal">Apply dates</button>
    </form>
  )
}

function Notice({ title, text }: { title: string; text: string }) {
  return <section className="analytics-card analytics-notice" role="status"><h2>{title}</h2><p>{text}</p></section>
}

function Report({ report, site, siteLabel, range, days, weekly }: {
  report: VisitorReport | null; site: string; siteLabel: string; range: Range; days: number; weekly: boolean
}) {
  if (!report) return <p className="analytics-note" role="status">Loading visitors…</p>
  const locations = <RankingTable title="Where they were" label={report.cityLocations ? "Approximate city" : "Place"}
    countLabel={report.cityLocations ? 'Pageviews' : 'Visitors'}
    rows={report.cityLocations ?? ('data' in report ? report.data.locations : undefined)}
    empty="No locations were recorded."
    hint={<>Locations are estimates. A VPN or mobile carrier can make the location inaccurate.
      {report.cityLocations && <> <a className="underline" href="https://db-ip.com">IP Geolocation by DB-IP</a></>}
    </>} />
  if (!('data' in report)) {
    const [title, text] = errors[report.status]
    return <><Notice title={title} text={text} />{report.cityLocations && locations}</>
  }
  const { data } = report
  const empty = data.visitors === 0
  const incompleteTotal = Boolean(report.missingSites?.length)
  const trackingNote = range.from < TRACKING_STARTED ? 'Tracking began on 20 Nov 2026.' : null
  const emptyPeriod = days === 1 ? 'No visitors on this day.' : `No visitors in these ${days} days.`
  return (
    <>
      {report.summary && !empty && (
        <section className="analytics-card analytics-summary">
          <span aria-hidden="true">✦</span>
          <div><h2>{weekly ? 'What changed this week' : 'Visitor summary'}</h2><p>{report.summary}</p></div>
        </section>
      )}
      {report.status === 'stale' && <p className="analytics-note" role="status">Showing cached counts while GoatCounter is paused.</p>}
      {report.missingSites && <p className="analytics-note" role="status">Counts are unavailable for {report.missingSites.join(', ')}.</p>}
      <section className={`analytics-card ${empty ? '' : 'analytics-trend'}`} aria-label="Visitor count">
        <div>
          <p className="analytics-number">{number.format(data.visitors)}</p>
          <h2 className="analytics-number-label">{incompleteTotal ? 'Visitors from reporting sites' : 'Visitors'}</h2>
          {empty ? <p className="analytics-empty">
            {trackingNote ? range.to < TRACKING_STARTED ? trackingNote : `${emptyPeriod} ${trackingNote}` : incompleteTotal ? 'No visitors from reporting sites in this range.' : emptyPeriod}
            {site === 'sql' && range.to >= TRACKING_STARTED && ' The SQL workshop counts people once they start a stage. Opening the landing page alone does not count.'}
          </p> : <p className="analytics-note mt-4">A visitor is a person counted once per day, not every page they opened. Bots and people with ad blockers are usually missed.</p>}
        </div>
        {!empty && <div className="min-w-0">
          <Chart range={range} trend={data.trend} label={`Daily visitors for ${siteLabel}`} />
          {trackingNote && <p className="analytics-note">{trackingNote} Earlier days are blank.</p>}
        </div>}
      </section>
      {!empty && <>
        {report.incomplete && <p className="analytics-note" role="status">Some visitor details couldn’t be loaded.</p>}
        <div className="analytics-breakdowns">
          <RankingTable title="Pages they opened" label="Page" rows={data.pages} empty="No pages were recorded." />
          <RankingTable title="How they arrived" label="Source" rows={data.referrers} empty="No sources were recorded."
            hint="Direct / unknown includes typed addresses, bookmarks, and apps that hide the referrer." />
          {locations}
        </div>
      </>}
      {empty && report.cityLocations && locations}
    </>
  )
}

function RankingTable({ title, label, countLabel = 'Visitors', rows, empty, hint }: {
  title: string; label: string; countLabel?: string; rows?: Ranking; empty: string; hint?: ReactNode
}) {
  const id = useId()
  const max = Math.max(1, ...(rows ?? []).map((row) => row.count))
  return (
    <section className="analytics-card">
      <h2 id={id}>{title}</h2>
      {rows?.length ? (
        <table className="analytics-ranking" aria-labelledby={id}>
          <thead><tr><th scope="col">{label}</th><th scope="col">{countLabel}</th></tr></thead>
          <tbody>{rows.map((row, index) => (
            <tr key={`${row.label}-${index}`} style={{ '--bar': `${100 * row.count / max}%` } as CSSProperties}>
              <th scope="row">{row.label}</th><td>{number.format(row.count)}</td>
            </tr>
          ))}</tbody>
        </table>
      ) : <p className="analytics-note mt-2">{rows ? empty : 'Temporarily unavailable.'}</p>}
      {hint && <p className="analytics-note mt-3">{hint}</p>}
    </section>
  )
}
