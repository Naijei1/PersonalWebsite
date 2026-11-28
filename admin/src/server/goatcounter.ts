import { setTimeout as delay } from 'node:timers/promises'
import { GOATCOUNTER_SITES } from './config.js'
import { eachDay, validDay } from '../shared/range.js'
import { TRACKING_STARTED, type Breakdown, type Ranking, type VisitorData, type VisitorReport } from '../shared/visitors.js'

const HOUR = 3_600_000
const PARTIAL_TTL = 60_000
const REQUEST_SPACING = 300
export type GoatCounterSite = typeof GOATCOUNTER_SITES[number]
export type VisitorRange = { from: string; to: string }
type RatedRow = { name: string; count: number }

function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('Invalid count')
  return value
}

function top(rows: Ranking): Ranking {
  return rows.sort((a, b) => b.count - a.count).slice(0, 10)
}

function errorReport(error: unknown): VisitorReport {
  if (error === 429) return { status: 'rate-limited' }
  return { status: error === 401 || error === 403 ? 'unauthorized' : 'unavailable' }
}

export function createGoatCounter(token: string | null, fetcher = fetch, now = Date.now) {
  const cache = new Map<string, { expires: number; report: Extract<VisitorReport, { data: VisitorData }> }>()
  const pending = new Map<string, Promise<VisitorReport>>()
  let retryAt = 0
  let nextRequest = 0
  let queue = Promise.resolve()

  function get(site: GoatCounterSite, range: VisitorRange, endpoint: string) {
    const request = queue.then(async () => {
      while (performance.now() < nextRequest) await delay(Math.ceil(nextRequest - performance.now()))
      if (now() < retryAt) throw 429
      const params = new URLSearchParams({ start: `${range.from}T00:00:00Z`, end: `${range.to}T23:59:59Z` })
      if (endpoint !== 'total') params.set('limit', '10')
      nextRequest = performance.now() + REQUEST_SPACING
      const res = await fetcher(`https://${site.code}.goatcounter.com/api/v0/stats/${endpoint}?${params}`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(5000),
        redirect: 'error',
      })
      if (res.status === 429) {
        const retry = res.headers.get('Retry-After') || ''
        const until = /^\d+$/.test(retry) ? now() + Number(retry) * 1000 : Date.parse(retry)
        retryAt = Number.isFinite(until) ? Math.max(now(), until) : now() + PARTIAL_TTL
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined)
        throw res.status
      }
      return res.json()
    })
    queue = request.then(() => undefined, () => undefined)
    return request
  }

  async function refresh(site: GoatCounterSite, range: VisitorRange, key: string): Promise<VisitorReport> {
    function label(value: unknown, fallback: string): string {
      if (typeof value !== 'string') throw new Error('Invalid label')
      const clean = token ? value.replaceAll(token, '[redacted]') : value
      return clean.trim() || fallback
    }

    const load = (endpoint: string) => get(site, range, endpoint)
    let data: VisitorData
    try {
      const total = await load('total')
      const trend = (total.stats as { day: string; daily: number }[])
        .filter(({ day }) => validDay(day) && day >= range.from && day <= range.to)
        .map(({ day, daily }) => ({ day, visitors: count(daily) }))
        .sort((a, b) => a.day.localeCompare(b.day))
      data = { visitors: count(total.total), trend }
    } catch (error) {
      const cached = cache.get(key)
      return error === 429 && cached ? { ...cached.report, status: 'stale' } : errorReport(error)
    }

    let incomplete = false
    let paused = false
    async function breakdown(loadRows: () => Promise<Ranking>): Promise<Ranking | undefined> {
      if (paused) return undefined
      try {
        return top(await loadRows())
      } catch (error) {
        incomplete = true
        paused = error === 429
        return undefined
      }
    }

    if (data.visitors > 0) {
      data.pages = await breakdown(async () => ((await load('hits')).hits as { event: boolean; path: string; count: number }[])
        .filter((hit) => hit.event === false).map((hit) => ({ label: label(hit.path, '/'), count: count(hit.count) })))
      data.referrers = await breakdown(async () => ((await load('toprefs')).stats as RatedRow[])
        .map((row) => ({ label: label(row.name, 'Direct / unknown'), count: count(row.count) })))
      data.locations = await breakdown(async () => {
        const countries = ((await load('locations')).stats as (RatedRow & { id: string })[])
          .map((row) => ({ id: row.id, label: label(row.name, 'Unknown'), count: count(row.count) }))
          .sort((a, b) => b.count - a.count)
        const rows: Ranking = []
        for (const [index, country] of countries.entries()) {
          const regions = index < 5 && /^[A-Z]{2}$/.test(country.id) ? await breakdown(async () => {
            const { stats } = await load(`locations/${country.id}`)
            return (stats as RatedRow[]).map((row) => {
              const region = label(row.name, '')
              const unknown = country.id === 'US' ? 'state unknown' : 'region unknown'
              return { label: region ? `${region}, ${country.label}` : `${country.label} (${unknown})`, count: count(row.count) }
            })
          }) : undefined
          rows.push(...(regions?.length ? regions : [{ label: country.label, count: country.count }]))
        }
        return rows
      })
    }

    const report = { status: 'ok' as const, data, ...(incomplete ? { incomplete } : {}) }
    cache.delete(key)
    if (cache.size >= 256) cache.delete(cache.keys().next().value!)
    cache.set(key, { expires: now() + (incomplete ? PARTIAL_TTL : HOUR), report })
    return report
  }

  return (site: GoatCounterSite, range: VisitorRange): Promise<VisitorReport> => {
    if (!token) return Promise.resolve({ status: 'not-configured' })
    const key = `${site.key}:${range.from}:${range.to}`
    const cached = cache.get(key)
    if (cached && now() < cached.expires) return Promise.resolve(cached.report)
    const active = pending.get(key)
    if (active) return active
    const request = refresh(site, range, key).finally(() => pending.delete(key))
    pending.set(key, request)
    return request
  }
}

export function combineVisitors(sites: readonly GoatCounterSite[], reports: VisitorReport[]): VisitorReport {
  const available = reports.flatMap((report, index) => 'data' in report ? [{ site: sites[index], report }] : [])
  if (!available.length) {
    return reports.find((report) => report.status === 'rate-limited') ?? reports[0] ?? { status: 'unavailable' }
  }
  const missingSites = sites.filter((_, index) => !('data' in reports[index])).map((site) => site.host)
  const days = new Map<string, number>()
  for (const { report } of available) {
    for (const { day, visitors } of report.data.trend) days.set(day, (days.get(day) ?? 0) + visitors)
  }
  function combine(key: Breakdown): Ranking | undefined {
    const items = available.flatMap(({ site, report }) => {
      const rows = report.data[key]
      return rows ? [key === 'pages' ? rows.map((row) => ({ ...row, label: `${site.host}${row.label}` })) : rows] : []
    })
    if (items.length === 0) return undefined
    const counts = new Map<string, number>()
    for (const { label, count } of items.flat()) counts.set(label, (counts.get(label) ?? 0) + count)
    return top(Array.from(counts, ([label, count]) => ({ label, count })))
  }
  return {
    status: available.some(({ report }) => report.status === 'stale') ? 'stale' : 'ok',
    data: {
      visitors: available.reduce((sum, { report }) => sum + report.data.visitors, 0),
      trend: Array.from(days, ([day, visitors]) => ({ day, visitors })).sort((a, b) => a.day.localeCompare(b.day)),
      pages: combine('pages'), referrers: combine('referrers'), locations: combine('locations'),
    },
    ...(available.some(({ report }) => report.incomplete) ? { incomplete: true } : {}),
    ...(missingSites.length ? { missingSites } : {}),
  }
}

export function fixtureVisitors(range: VisitorRange, empty: boolean): VisitorReport {
  const daily = [2, 3, 2, 3, 4, 1, 0]
  const trend = eachDay(range.from, range.to).filter((day) => day >= TRACKING_STARTED)
    .map((day, i) => ({ day, visitors: empty ? 0 : daily[i % daily.length] }))
  const visitors = trend.reduce((sum, point) => sum + point.visitors, 0)
  return {
    status: 'ok',
    data: {
      visitors, trend,
      pages: top(visitors ? [{ label: '/', count: visitors - 1 }, ...['/paxos', '/downloader', '/gnarly-land'].map((label) => ({ label, count: 1 }))] : []),
      referrers: top(visitors ? [{ label: 'Direct / unknown', count: Math.max(0, visitors - 2) }, { label: 'linkedin.com', count: 2 }, { label: 'Google', count: 1 }] : []),
      locations: top(visitors ? [{ label: 'New York, United States', count: Math.max(1, visitors - 3) },
        { label: 'California, United States', count: 2 }, { label: 'Massachusetts, United States', count: 1 },
        { label: 'India', count: 1 }, { label: 'United States (state unknown)', count: 1 }] : []),
    },
  }
}
