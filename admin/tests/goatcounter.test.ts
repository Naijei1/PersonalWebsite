import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sealData } from 'iron-session'
import { GOATCOUNTER_SITES } from '../src/server/config.js'
import { combineVisitors, createGoatCounter } from '../src/server/goatcounter.js'
import { defaultRange, parseRange } from '../src/shared/range.js'
import { OWNER_EMAIL } from '../src/server/access.js'
import { apiHeaders, SECRET, testConfig, withServer } from './harness.js'

const [site, otherSite] = GOATCOUNTER_SITES
const range = { from: '2026-11-21', to: '2026-11-27' }
const token = 'only-for-this-mock'
const responses = {
  total: { total: 7, total_events: 18, stats: [{ day: '2026-11-20', daily: 9 }, { day: range.from, daily: 7 }, { day: range.to, daily: 0 }] },
  hits: { hits: [{ event: false, path: '/docs', count: 5 }, { event: true, path: 'click', count: 2 }] },
  toprefs: { stats: [{ name: '', count: 3 }, { name: 'example.org', count: 2 }] },
  locations: { stats: [{ id: 'US', name: 'United States', count: 4 }, { id: 'IN', name: 'India', count: 1 }] },
  'locations/US': { stats: [{ name: '', count: 1 }, { name: 'New York', count: 3 }] },
  'locations/IN': { stats: [] },
}

const mockFetch: typeof fetch = async (input, init) => {
  const url = new URL(String(input))
  assert.equal(url.origin, 'https://naijei.goatcounter.com')
  assert.equal(new Headers(init?.headers).get('authorization'), `Bearer ${token}`)
  const endpoint = url.pathname.replace('/api/v0/stats/', '') as keyof typeof responses
  assert.equal(url.searchParams.get('start'), `${range.from}T00:00:00Z`)
  assert.equal(url.searchParams.get('end'), `${range.to}T23:59:59Z`)
  assert.equal(url.searchParams.get('limit'), endpoint === 'total' ? null : '10')
  return Response.json(responses[endpoint])
}

test('parses regional data, coalesces concurrent calls, caches for an hour and honors Retry-After', async () => {
  let calls = 0, now = 0, limited = false
  const load = createGoatCounter(token, async (...args) => {
    calls++
    return limited ? new Response(token, { status: 429, headers: { 'Retry-After': '60' } }) : mockFetch(...args)
  }, () => now)
  const [report, concurrent] = await Promise.all([load(site, range), load(site, range)])
  assert.deepEqual(report, { status: 'ok', data: {
    visitors: 7, trend: [{ day: range.from, visitors: 7 }, { day: range.to, visitors: 0 }],
    pages: [{ label: '/docs', count: 5 }], locations: [{ label: 'New York, United States', count: 3 }, { label: 'United States (state unknown)', count: 1 }, { label: 'India', count: 1 }],
    referrers: [{ label: 'Direct / unknown', count: 3 }, { label: 'example.org', count: 2 }],
  } })
  assert.deepEqual(concurrent, report)
  now = 3_599_999
  assert.deepEqual(await load(site, range), report)
  assert.equal(calls, 6)
  limited = true
  now++
  assert.deepEqual(await load(site, range), { ...report, status: 'stale' })
  assert.equal((await load(site, { from: range.to, to: range.to })).status, 'rate-limited')
  assert.equal(calls, 7)
  now += 60_000
  limited = false
  assert.deepEqual(await load(site, range), report)
  assert.equal(calls, 13)
})

test('missing config makes no requests and upstream failures stay isolated and scrubbed', async () => {
  let calls = 0
  const fail: typeof fetch = async () => { calls++; throw new Error(token) }
  assert.deepEqual(await createGoatCounter(null, fail)(site, range), { status: 'not-configured' })
  assert.equal(calls, 0)
  assert.deepEqual(await createGoatCounter(token, fail)(site, range), { status: 'unavailable' })
  for (const status of [401, 403, 500]) {
    const load = createGoatCounter(token, async (url, init) => String(url).includes(otherSite.code)
      ? new Response(token, { status }) : mockFetch(url, init))
    assert.deepEqual(await load(otherSite, range), { status: status === 500 ? 'unavailable' : 'unauthorized' })
    assert.equal((await load(site, range)).status, 'ok')
  }
})

test('visitor API requires an owner session and keeps the token out of responses', async () => {
  let status = 401
  await withServer({ config: testConfig({ GOATCOUNTER_API_TOKEN: token }), goatcounterFetch: (url, init) =>
    status === 401 ? Promise.resolve(new Response(token, { status }))
      : String(url).includes('/toprefs?') ? Promise.resolve(Response.json({ stats: [{ name: `source-${token}`, count: 3 }] }))
        : mockFetch(url, init),
    now: () => new Date('2026-11-27T15:00:00Z'),
  }, async ({ base, origin }) => {
    const url = `${base}/api/goatcounter`
    assert.equal((await fetch(url, { headers: apiHeaders(origin) })).status, 401)
    const sealed = await sealData({ email: OWNER_EMAIL }, { password: SECRET, ttl: 3600 })
    const cookie = `naijei_admin=${sealed}`
    assert.equal((await fetch(url, { headers: apiHeaders('https://example.com', cookie) })).status, 403)
    const headers = apiHeaders(origin, cookie)
    assert.deepEqual(await (await fetch(url, { headers })).json(), { status: 'unauthorized' })
    status = 200
    const body = await (await fetch(url, { headers })).text()
    assert.equal(JSON.parse(body).data.visitors, 7)
    assert.equal(body.includes(token), false)
  })
})


test('UTC default is today and six preceding days', () => {
  const now = new Date('2026-11-26T22:30:00-05:00')
  assert.deepEqual(defaultRange(now), range)
  assert.deepEqual(parseRange(undefined, undefined, now), range)
  assert.deepEqual(parseRange(undefined, 'invalid', now), { error: 'bad-date' })
})

test('concurrent sites share a serialized request queue with at most four starts per rolling second', async () => {
  const starts: number[] = []
  let inFlight = 0
  const load = createGoatCounter(token, async (input) => {
    assert.equal(inFlight++, 0)
    starts.push(performance.now())
    await new Promise((resolve) => setTimeout(resolve, 12))
    inFlight--
    const endpoint = new URL(String(input)).pathname.replace('/api/v0/stats/', '') as keyof typeof responses
    return Response.json(responses[endpoint])
  })
  const reports = await Promise.all([load(site, range), load(otherSite, range)])
  assert.equal(starts.length, 12)
  assert.ok(starts.slice(1).every((start, i) => start - starts[i] >= 299))
  assert.ok(starts.slice(4).every((start, i) => start - starts[i] >= 1000))
  const combined = combineVisitors([site, otherSite], reports)
  assert.ok('data' in combined)
  assert.equal(combined.data.visitors, 14)
  assert.equal(combined.data.trend[0].visitors, 14)
  assert.deepEqual(combined.data.locations?.[0], { label: 'New York, United States', count: 6 })
  assert.deepEqual(combined.data.pages?.map(({ label }) => label), [`${site.host}/docs`, `${otherSite.host}/docs`])
  const partial = combineVisitors([site, otherSite], [reports[0], { status: 'unauthorized' }])
  assert.ok('data' in partial)
  assert.equal(partial.data.visitors, 7)
  assert.deepEqual(partial.missingSites, [otherSite.host])
})

test('a later 429 keeps the total, trend and completed lists and pauses new requests', async () => {
  let calls = 0
  const now = Date.parse('2026-11-27T10:00:00Z')
  const load = createGoatCounter(token, async (...args) => {
    calls++
    if (String(args[0]).includes('/toprefs?')) {
      return new Response(token, { status: 429, headers: { 'Retry-After': new Date(now + 120_000).toUTCString() } })
    }
    return mockFetch(...args)
  }, () => now)
  const report = await load(site, range)
  assert.ok('data' in report && report.incomplete)
  assert.equal(report.data.visitors, 7)
  assert.equal(report.data.trend.length, 2)
  assert.deepEqual(report.data.pages, [{ label: '/docs', count: 5 }])
  assert.equal(report.data.referrers, undefined)
  assert.equal(report.data.locations, undefined)
  assert.deepEqual(await load(site, range), report)
  assert.deepEqual(await load(otherSite, range), { status: 'rate-limited' })
  assert.equal(calls, 3)
})

test('a failed region drill-down keeps country counts and previously loaded regions', async () => {
  const load = createGoatCounter(token, async (...args) => String(args[0]).includes('/locations/IN?')
    ? new Response(token, { status: 500 }) : mockFetch(...args))
  const report = await load(site, range)
  assert.ok('data' in report && report.incomplete)
  assert.deepEqual(report.data.locations, [
    { label: 'New York, United States', count: 3 },
    { label: 'United States (state unknown)', count: 1 },
    { label: 'India', count: 1 },
  ])
})
