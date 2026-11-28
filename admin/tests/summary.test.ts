import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sealData } from 'iron-session'
import { OWNER_EMAIL } from '../src/server/access.js'
import { createVisitorSummary, type Converse } from '../src/server/summary.js'
import { apiHeaders, SECRET, testConfig, withServer } from './harness.js'

const range = { from: '2026-11-17', to: '2026-11-23' }
const sensitive = 'private@example.org'
const sample = {
  visitors: 3,
  trend: [{ day: '2026-11-19', visitors: 0 }, { day: '2026-11-20', visitors: 3 }],
  pages: [{ label: '/paxos', count: 2 }, { label: `/reset/opaque-token?email=${sensitive}`, count: 1 }],
  referrers: [{ label: 'linkedin.com', count: 2 }, { label: 'https://192.0.2.1/', count: 1 }],
  locations: [{ label: 'New York, United States', count: 3 }],
  visitorIP: '192.0.2.1',
  raw: { email: sensitive, body: 'raw-request-body', token: 'test-api-token' },
}
const text = 'Three people visited naijei.com. Two arrived from LinkedIn. Tracking began on 20 November.'

function output(text: string): Awaited<ReturnType<Converse>> {
  return { output: { message: { role: 'assistant', content: [{ text }] } } }
}

test('Converse receives safe aggregates only and omits days before tracking', async () => {
  let calls = 0
  let now = 0
  const summarize = createVisitorSummary({}, async (input, signal) => {
    calls++
    assert.equal(input.modelId, 'us.amazon.nova-lite-v1:0')
    assert.ok(!signal.aborted)
    assert.match(input.system?.[0].text ?? '', /tracking had not started/)
    const payload = input.messages?.[0].content?.[0].text ?? ''
    assert.doesNotMatch(payload, /192\.0\.2\.1|private@example\.org|opaque-token|raw-request-body|test-api-token|2026-11-19/)
    assert.deepEqual(JSON.parse(payload), {
      site: 'naijei.com', ...range, visitors: 3,
      trend: [{ day: '2026-11-20', visitors: 3 }],
      pages: [{ label: '/paxos', count: 2 }, { label: 'Other pages', count: 1 }],
      referrers: [{ label: 'LinkedIn', count: 2 }, { label: 'Other sources', count: 1 }],
      locations: sample.locations,
    })
    return output(text)
  }, () => now)
  assert.deepEqual(await Promise.all([summarize('naijei.com', range, sample), summarize('naijei.com', range, sample)]), [text, text])
  assert.equal(await summarize('naijei.com', range, sample), text)
  assert.equal(calls, 1)
  now += 3_600_000
  assert.equal(await summarize('naijei.com', range, sample), text)
  assert.equal(calls, 2)
})

test('visitor API includes a cached summary only when configured and available', async () => {
  const now = () => new Date('2026-11-23T00:00:00Z')
  const goatcounterFetch: typeof fetch = async (url) => {
    if (String(url).includes('/total?')) return Response.json({ total: 3, stats: [{ day: '2026-11-20', daily: 3 }] })
    if (String(url).includes('/hits?')) return Response.json({ hits: [] })
    return Response.json({ stats: [] })
  }
  for (const state of ['disabled', 'failure', 'success']) {
    let calls = 0
    const config = testConfig({ GOATCOUNTER_API_TOKEN: 'test-api-token',
      BEDROCK_SUMMARY: state === 'disabled' ? undefined : '1', BEDROCK_SUMMARY_MODEL: 'custom-model', AWS_REGION: 'us-east-1' })
    await withServer({ config, now, goatcounterFetch, bedrockConverse: async (input) => {
      calls++
      assert.equal(input.modelId, 'custom-model')
      if (state === 'failure') throw new Error('Bedrock failed')
      return output(text)
    } }, async ({ base, origin }) => {
      const sealed = await sealData({ email: OWNER_EMAIL }, { password: SECRET, ttl: 3600 })
      const headers = apiHeaders(origin, `naijei_admin=${sealed}`)
      const url = `${base}/api/goatcounter?from=${range.from}&to=${range.to}`
      for (let i = 0; i < 2; i++) {
        const report = await (await fetch(url, { headers })).json()
        assert.equal(report.data.visitors, 3)
        assert.equal(report.summary, state === 'success' ? text : undefined)
      }
      assert.equal(calls, state === 'disabled' ? 0 : 1)
    })
  }
})
