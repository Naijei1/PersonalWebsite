import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { sealData } from 'iron-session'
import { OWNER_EMAIL } from '../src/server/access.js'
import { apiHeaders, SECRET, testConfig, withServer } from './harness.js'

const origin = 'https://naijei.com'
const ip = '198.51.100.42'
const agent = 'Mozilla/5.0 test-visitor'
const token = 'private-test-token'
const place = { city: 'San Francisco', region: 'California', country: 'United States' }
const proxy = { CITY_TRUST_LOCAL_PROXY: '1' }

function beacon(base: string, headers: Record<string, string> = {}, body: unknown = { path: '/' }) {
  return fetch(`${base}/api/city`, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json', 'x-city-client-ip': ip, 'user-agent': agent, ...headers },
    body: JSON.stringify(body),
  })
}

async function empty(response: Response, status = 204) {
  assert.equal(response.status, status)
  assert.equal(response.headers.get('set-cookie'), null)
  assert.equal(response.headers.get('access-control-allow-credentials'), null)
  assert.equal(await response.text(), '')
}

test('city CORS accepts only the seven first-party origins, without credentials', async () => {
  await withServer({}, async ({ base }) => {
    for (const host of ['naijei.com', 'www.naijei.com', 'flashcards.naijei.com', 'voter.naijei.com', 'sql.naijei.com', 'gnarlynav.com', 'www.gnarlynav.com']) {
      const origin = `https://${host}`
      const preflight = await fetch(`${base}/api/city`, { method: 'OPTIONS', headers: {
        origin, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type',
      } })
      assert.equal(preflight.headers.get('access-control-allow-origin'), origin)
      assert.equal(preflight.headers.get('access-control-allow-methods'), 'POST, OPTIONS')
      assert.equal(preflight.headers.get('access-control-allow-headers'), 'Content-Type')
      assert.equal(preflight.headers.get('vary'), 'Origin')
      await empty(preflight)
      const post = await beacon(base, { origin })
      assert.equal(post.headers.get('access-control-allow-origin'), origin)
      await empty(post)
    }
    for (const origin of ['https://naijei.com.evil.test', 'http://naijei.com', 'https://admin.naijei.com', 'null', '']) {
      for (const response of [await beacon(base, { origin }), await fetch(`${base}/api/city`, { method: 'OPTIONS', headers: { origin } })]) {
        assert.equal(response.headers.get('access-control-allow-origin'), null)
        await empty(response, 403)
      }
    }
  })
})

test('city collection skips privacy signals and bots, and limits each resolved client address', async () => {
  let calls = 0
  let now = Date.parse('2026-11-27T15:00:00Z')
  await withServer({ config: testConfig(proxy), cityPerMinute: 1, now: () => new Date(now), cityLookup: () => { calls++; return place } }, async ({ base, dataFile }) => {
    for (const headers of [{ dnt: '1' }, { 'sec-gpc': '1' }, { 'user-agent': 'Googlebot' }, { 'sec-purpose': 'prefetch;prerender' }, { purpose: 'prefetch' }] as Record<string, string>[]) {
      await empty(await beacon(base, headers))
    }
    assert.equal(calls, 0)
    assert.equal(existsSync(`${dataFile}.city.ndjson`), false)
    await empty(await beacon(base))
    await empty(await beacon(base), 429)
    await empty(await beacon(base, { 'x-city-client-ip': '203.0.113.86', origin: 'https://flashcards.naijei.com' }))
    assert.equal(calls, 2)
    now += 60_000
    await empty(await beacon(base))
    assert.equal(calls, 3)
  })
})

test('missing DB, invalid proxy addresses and lookup errors produce quiet no-ops', async (t) => {
  const log = t.mock.method(console, 'error', () => {})
  let lookups = 0
  const fail = () => { lookups++; throw new Error(`${ip} ${agent} ${token}`) }
  await withServer({ cityLookup: fail }, async ({ base, dataFile }) => {
    await empty(await beacon(base, { 'x-forwarded-for': ip }))
    assert.equal(existsSync(`${dataFile}.city.ndjson`), false)
    assert.equal(lookups, 0)
  })
  await withServer({ config: testConfig({ ...proxy, CITY_DB_PATH: '/nonexistent/dbip.mmdb' }) }, async ({ base, dataFile }) => {
    await empty(await beacon(base))
    assert.equal(existsSync(`${dataFile}.city.ndjson`), false)
  })
  await withServer({ config: testConfig(proxy), cityLookup: fail }, async ({ base, dataFile }) => {
    await empty(await beacon(base, { 'x-city-client-ip': `${ip}, 127.0.0.1`, 'x-forwarded-for': ip }))
    assert.equal(lookups, 0)
    await empty(await beacon(base))
    assert.equal(lookups, 1)
    assert.equal(existsSync(`${dataFile}.city.ndjson`), false)
  })
  assert.equal(log.mock.callCount(), 0)
})

test('the city store keeps only six fields, and only the owner sees city rankings and state fallback', async (t) => {
  const log = t.mock.method(console, 'error', () => {})
  const sealed = await sealData({ email: OWNER_EMAIL }, { password: SECRET, ttl: 3600 })
  const now = () => new Date('2026-11-26T22:00:00-05:00')
  const goatcounterFetch: typeof fetch = async (input, init) => {
    assert.equal(new Headers(init?.headers).get('authorization'), `Bearer ${token}`)
    switch (new URL(String(input)).pathname) {
      case '/api/v0/stats/total': return Response.json({ total: 6, stats: [] })
      case '/api/v0/stats/hits': return Response.json({ hits: [] })
      case '/api/v0/stats/toprefs': return Response.json({ stats: [{ name: token, count: 1 }] })
      case '/api/v0/stats/locations': return Response.json({ stats: [{ id: 'US', name: 'United States', count: 6 }] })
      case '/api/v0/stats/locations/US': return Response.json({ stats: [{ name: 'New York', count: 6 }] })
      default: assert.fail('Unexpected GoatCounter request')
    }
  }
  await withServer({ config: testConfig({ ...proxy, GOATCOUNTER_API_TOKEN: token }), now, goatcounterFetch,
    cityLookup: (address) => { assert.equal(address, ip); return place },
  }, async ({ base, origin: adminOrigin, dataFile }) => {
    await empty(await beacon(base, {}, { path: '/', site: 'gnarly' }), 400)
    await empty(await beacon(base, {}, { path: `/${ip}?token=${token}` }), 400)
    await empty(await beacon(base, { authorization: `Bearer ${token}`, 'x-forwarded-for': '203.0.113.7' }, { path: '/gnarly-land/' }))
    await empty(await beacon(base, {}, { path: `/${ip}/${token}` }))
    const disk = readFileSync(`${dataFile}.city.ndjson`, 'utf8')
    assert.deepEqual(disk.trim().split('\n').map((line) => JSON.parse(line)), ['/gnarly-land/', '/other'].map((path) => ({
      site: 'naijei', path, day: '2026-11-27', ...place,
    })))
    assert.equal(log.mock.callCount(), 0)
    const url = `${base}/api/goatcounter`
    assert.equal((await fetch(url, { headers: apiHeaders(adminOrigin) })).status, 401)
    const headers = apiHeaders(adminOrigin, `naijei_admin=${sealed}`)
    const preferred = await (await fetch(url, { headers })).text()
    for (const secret of [ip, agent, token]) {
      assert.equal(disk.includes(secret), false)
      assert.equal(preferred.includes(secret), false)
    }
    assert.deepEqual(JSON.parse(preferred).cityLocations, [{ label: 'San Francisco, California, United States', count: 2 }])
    for (const query of ['site=gnarly', 'from=2026-11-26&to=2026-11-26']) {
      const fallback = await (await fetch(`${url}?${query}`, { headers })).json()
      assert.equal(fallback.cityLocations, undefined)
      assert.deepEqual(fallback.data.locations, [{ label: 'New York, United States', count: 6 }])
    }
  })
})

test('city paths from other sites stay published routes, not the naijei bucket', async () => {
  await withServer({ config: testConfig(proxy), cityLookup: () => place }, async ({ base, dataFile }) => {
    await empty(await beacon(base, { origin: 'https://flashcards.naijei.com' }, { path: '/skills/verbs' }))
    await empty(await beacon(base, { origin: 'https://voter.naijei.com' }, { path: '/privacy' }))
    await empty(await beacon(base, { origin: 'https://sql.naijei.com' }, { path: '/stage-1' }))
    const rows = readFileSync(`${dataFile}.city.ndjson`, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    assert.deepEqual(rows.map((row) => [row.site, row.path]), [
      ['flashcards', '/skills/verbs'],
      ['voter', '/privacy'],
      ['sql', '/stage-1'],
    ])
  })
})

test('city rankings are available with no GoatCounter token, and the demo needs no database', async () => {
  const sealed = await sealData({ email: OWNER_EMAIL }, { password: SECRET, ttl: 3600 })
  await withServer({ config: testConfig(proxy), cityLookup: () => place }, async ({ base, origin }) => {
    await empty(await beacon(base))
    const report = await (await fetch(`${base}/api/goatcounter`, { headers: apiHeaders(origin, `naijei_admin=${sealed}`) })).json()
    assert.equal(report.status, 'not-configured')
    assert.equal(report.cityLocations[0].label, 'San Francisco, California, United States')
  })
  await withServer({ config: testConfig({ ADMIN_DEMO: '1' }), now: () => new Date('2026-11-27T15:00:00Z') }, async ({ base, origin }) => {
    const report = await (await fetch(`${base}/api/goatcounter`, { headers: apiHeaders(origin) })).json()
    assert.equal(report.cityLocations[0].label, 'Ithaca, New York, United States')
  })
})
