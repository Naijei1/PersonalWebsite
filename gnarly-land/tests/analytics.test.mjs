import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

const source = readFileSync(new URL('../public/analytics.js', import.meta.url), 'utf8')
const portfolioSource = readFileSync(new URL('../../public/analytics.js', import.meta.url), 'utf8')
function browser(url, tags = ['data-gnarly'], navigator = {}, script = source) {
  const location = new URL(url)
  const scripts = [], hits = [], beacons = []
  const window = new EventTarget()
  const history = { pushState() {}, replaceState() {} }
  const document = {
    currentScript: { hasAttribute: (attr) => tags.includes(attr) },
    createElement: () => ({ dataset: {} }), head: { append: (script) => scripts.push(script) },
    title: 'Private name', referrer: 'https://example.org/secret?name=private',
  }
  const fetch = (url, options) => {
    beacons.push({ url, options })
    return Promise.reject(new Error('Offline'))
  }
  const install = () => runInNewContext(script, { window, history, location, document, navigator, fetch, URL })
  install()
  function ready() {
    window.goatcounter.count = (hit) => hits.push({ ...hit })
    scripts[0].onload()
  }
  return { scripts, hits, beacons, window, history, location, ready, install }
}

test('loads count.js only for a production site and selects the code at runtime', () => {
  for (const host of ['admin.naijei.com', 'localhost', '127.0.0.1', '192.168.1.2', 'main.example.amplifyapp.com', 'gnarlynav.com.example']) {
    assert.deepEqual(browser(`https://${host}/`).scripts, [])
  }
  assert.deepEqual(browser('file:///index.html').scripts, [])
  assert.deepEqual(browser('https://gnarlynav.com/', []).scripts, [])
  assert.deepEqual(browser('https://naijei.com/gnarly/map', ['data-404']).scripts, [])
  const missing = browser('https://naijei.com/private-name', ['data-404'])
  missing.ready()
  assert.equal(missing.hits[0].path, '/404.html')
  for (const [host, code, path] of [['naijei.com', 'naijei', '/gnarly-land/'], ['gnarlynav.com', 'gnarlynav', '/']]) {
    for (const prefix of ['', 'www.']) {
      const b = browser(`https://${prefix}${host}${path}?email=private#private`)
      assert.equal(b.window.goatcounter.no_onload, true)
      assert.equal(b.window.goatcounter.allow_local, false)
      assert.equal(b.scripts[0].dataset.goatcounter, `https://${code}.goatcounter.com/count`)
      assert.equal(b.scripts[0].src, 'https://gc.zgo.at/count.js')
      b.ready()
      assert.equal(b.hits[0].path, path)
      assert.equal(b.hits[0].event, false)
      assert.equal(JSON.stringify(b.hits).includes('private'), false)
    }
  }
})

test('queues path changes, deduplicates adjacent paths, and groups unrecognized paths', () => {
  const b = browser('https://naijei.com/')
  b.window.dispatchEvent(new Event('hashchange'))
  b.location.pathname = '/downloader/'
  b.history.pushState()
  b.history.replaceState()
  b.ready()
  for (const path of ['/Alice', '/user@example.com', '/token/1e5dff9cb1a907cd', '/search/secret', '/']) {
    b.location.pathname = path
    b.window.dispatchEvent(new Event('popstate'))
  }
  assert.deepEqual(b.hits.map((hit) => hit.path), ['/', '/downloader/', '/other', '/'])
  assert.ok(b.hits.every((hit) => hit.title === 'naijei.com' && hit.referrer === 'https://example.org'))
})

for (const [name, script] of [['portfolio', portfolioSource], ['Gnarly', source]]) {
  test(`${name} posts a sanitized city beacon once per pageview and honors DNT and GPC`, () => {
    const b = browser('https://naijei.com/gnarly-land/?secret=token#hash', [], {}, script)
    b.install()
    b.window.dispatchEvent(new Event('hashchange'))
    assert.equal(b.beacons.length, 1)
    const [{ url, options }] = b.beacons
    assert.equal(url, 'https://admin.naijei.com/api/city')
    assert.equal(options.body, '{"path":"/gnarly-land/"}')
    assert.equal(options.method, 'POST')
    assert.equal(options.headers['Content-Type'], 'application/json')
    assert.equal(options.credentials, 'omit')
    assert.equal(options.referrerPolicy, 'no-referrer')
    assert.equal(options.keepalive, true)
    b.location.pathname = '/account/email@example.com'
    b.history.pushState()
    b.history.replaceState()
    assert.deepEqual(b.beacons.map((beacon) => beacon.options.body), ['{"path":"/gnarly-land/"}', '{"path":"/other"}'])
    for (const navigator of [{ doNotTrack: '1' }, { globalPrivacyControl: true }]) {
      assert.deepEqual(browser('https://naijei.com/', [], navigator, script).beacons, [])
    }
    for (const url of ['https://localhost/', 'file:///index.html', 'http://naijei.com/']) {
      assert.deepEqual(browser(url, [], {}, script).beacons, [])
    }
  })
}

test('Gnarly tag can post from gnarlynav.com with the existing hostname branch', () => {
  const b = browser('https://www.gnarlynav.com/')
  assert.equal(b.beacons[0].options.body, '{"path":"/"}')
  assert.deepEqual(browser('https://gnarlynav.com/', []).beacons, [])
})
