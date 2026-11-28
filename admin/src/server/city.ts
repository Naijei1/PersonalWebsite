import express, { type ErrorRequestHandler, type Request } from 'express'
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { isIP } from 'node:net'
import { dirname } from 'node:path'
import { looksLikeBot, cleanPath } from '../shared/events.js'
import { SITES, siteById } from '../shared/inventory.js'
import { addDays, utcDay, validDay } from '../shared/range.js'
import type { Ranking } from '../shared/visitors.js'
import { openCityLookup, type CityLookup, type Place } from './city-db.js'
import type { AppConfig } from './config.js'
import { RateLimiter } from './limit.js'

type Row = Place & { site: string; path: string; day: string }
const KNOWN_PATH = /^\/(?:index\.html|404\.html|(?:downloader|gnarly-land|paxos|demo)(?:\/(?:index\.html)?)?)?$/
const ORIGINS = new Map<string, string>(SITES.flatMap((site) => site.hosts.map((host) => [`https://${host}`, site.id] as const)))

function bucketPath(path: string, site: string): string {
  return site === 'naijei' || site === 'gnarly' ? (KNOWN_PATH.test(path) ? path : '/other') : path
}

class CityStore {
  private rows: Row[] = []
  private lastPrunedDay: string | undefined

  constructor(private readonly file: string, private readonly retention: number | null, day: string) {
    try {
      for (const line of readFileSync(file, 'utf8').split('\n')) {
        if (!line) continue
        try {
          const { site, path, day, city, region, country } = JSON.parse(line) as Row
          if (typeof site === 'string' && siteById(site) && typeof path === 'string' && cleanPath(path)
            && typeof day === 'string' && validDay(day) && typeof city === 'string'
            && typeof region === 'string' && typeof country === 'string') {
            this.rows.push({ site, path: bucketPath(path, site), day, city, region, country })
          }
        } catch {
          // Skip incomplete or unreadable rows.
        }
      }
      this.prune(day)
    } catch {
      // A missing or inaccessible city file does not block the admin.
    }
  }

  private cutoff(day: string) {
    return this.retention === null ? '' : addDays(day, -this.retention)
  }

  private prune(day: string) {
    if (day === this.lastPrunedDay) return
    const kept = this.rows.filter((row) => row.day >= this.cutoff(day))
    if (kept.length < this.rows.length) {
      const tmp = `${this.file}.tmp`
      writeFileSync(tmp, kept.map((row) => `${JSON.stringify(row)}\n`).join(''), { mode: 0o600 })
      renameSync(tmp, this.file)
      this.rows = kept
    }
    this.lastPrunedDay = day
  }

  append(row: Row) {
    this.prune(row.day)
    mkdirSync(dirname(this.file), { recursive: true })
    appendFileSync(this.file, `${JSON.stringify(row)}\n`, { mode: 0o600 })
    this.rows.push(row)
  }

  rank(site: string, range: { from: string; to: string }, day: string): Ranking {
    const from = range.from < this.cutoff(day) ? this.cutoff(day) : range.from
    const counts = new Map<string, number>()
    for (const row of this.rows) {
      if (!row.city || (site !== 'all' && row.site !== site) || row.day < from || row.day > range.to) continue
      const label = [row.city, row.region, row.country].filter(Boolean).join(', ')
      counts.set(label, (counts.get(label) ?? 0) + 1)
    }
    return Array.from(counts, ([label, count]) => ({ label, count }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)).slice(0, 10)
  }
}

function clientIp(req: Request, trustLocalProxy: boolean): string | undefined {
  const peer = req.socket.remoteAddress
  if (!peer) return
  const local = peer === '127.0.0.1' || peer === '::1' || peer === '::ffff:127.0.0.1'
  const candidate = local ? (trustLocalProxy ? req.get('x-city-client-ip') : undefined) : peer
  if (candidate && !candidate.includes('%') && isIP(candidate)) return candidate
}

export function createCityBeacon(options: {
  config: AppConfig; file: string; now: () => Date; lookup?: CityLookup; perMinute?: number
}) {
  const { config, file, now } = options
  const store = new CityStore(file, config.retentionDays, utcDay(now()))
  const lookup = config.demo === 'off' ? options.lookup ?? openCityLookup(config.cityDbPath) : undefined
  const limit = new RateLimiter(options.perMinute ?? 120, 60_000, () => now().getTime())
  const router = express.Router()
  function locate(req: Request) {
    const ip = clientIp(req, config.cityTrustLocalProxy)
    return ip ? lookup?.(ip) : undefined
  }
  router.use((req, res, next) => {
    res.vary('Origin')
    const origin = req.get('origin')
    const site = origin && ORIGINS.get(origin)
    if (!site) return res.status(403).end()
    res.set({
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '600',
      'Cross-Origin-Resource-Policy': 'cross-origin',
    })
    res.locals.site = site
    next()
  })
  router.options('/', (_req, res) => { res.status(204).end() })
  router.post('/', (req, res, next) => {
    if (req.get('sec-gpc') === '1' || req.get('dnt') === '1' || looksLikeBot(req.get('user-agent'))
      || /prefetch|prerender/i.test(`${req.get('sec-purpose') ?? ''} ${req.get('purpose') ?? ''}`)) {
      return res.status(204).end()
    }
    if (!limit.allow(clientIp(req, config.cityTrustLocalProxy) || req.socket.remoteAddress || 'unknown')) return res.status(429).end()
    if (!lookup) return res.status(204).end()
    next()
  }, express.json({ limit: '1kb', inflate: false }), (req, res) => {
    const path = typeof req.body?.path === 'string' && cleanPath(req.body.path)
    if (!path || Object.keys(req.body).length !== 1 || req.originalUrl.includes('?')) return res.status(400).end()
    try {
      const place = locate(req)
      if (place) {
        const { city, region, country } = place
        if (city || region || country) store.append({ site: res.locals.site, path: bucketPath(path, res.locals.site), day: utcDay(now()), city, region, country })
      }
    } catch {
      // DB and storage failures still receive an empty response. Errors can contain request data.
    }
    res.status(204).end()
  })
  const rejectInvalidBody: ErrorRequestHandler = (error, _req, res, _next) => {
    res.status(error?.type === 'entity.too.large' ? 413 : 400).end()
  }
  router.use(rejectInvalidBody)
  return { router, rank: (site: string, range: { from: string; to: string }) => store.rank(site, range, utcDay(now())) }
}
