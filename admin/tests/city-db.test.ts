import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openCityLookup } from '../src/server/city-db.js'

// Tiny MMDB fixture. The node table has a 96-bit IPv4 subtree prefix and an
// IPv6 record on the root's right branch. The IPv4 record uses a data pointer.
function text(value: string) {
  const bytes = Buffer.from(value)
  return Buffer.concat([Buffer.from([0x40 + bytes.length]), bytes])
}
function map(entries: Record<string, Buffer>) {
  return Buffer.concat([Buffer.from([0xe0 + Object.keys(entries).length]),
    ...Object.entries(entries).flatMap(([key, value]) => [text(key), value])])
}
function names(value: string) { return map({ names: map({ en: text(value) }) }) }

function tinyDb(bits: number) {
  const count = 97
  const record = map({
    city: names('Ithaca'),
    country: names('United States'),
    subdivisions: Buffer.concat([Buffer.from([1, 4]), names('New York')]),
  })
  const data = Buffer.concat([record, Buffer.from([0x20, 0])])
  const nodes = Buffer.alloc(count * bits / 4)
  for (let i = 0; i < count; i++) {
    const left = i === count - 1 ? count + 16 + record.length : i + 1
    const right = i === 0 ? count + 16 : count
    const offset = i * bits / 4
    if (bits === 28) {
      nodes.writeUIntBE(left, offset, 3)
      nodes.writeUIntBE(right, offset + 4, 3)
    } else {
      nodes.writeUIntBE(left, offset, bits / 8)
      nodes.writeUIntBE(right, offset + bits / 8, bits / 8)
    }
  }
  const metadata = map({ node_count: Buffer.from([0xc1, count]),
    record_size: Buffer.from([0xa1, bits]), ip_version: Buffer.from([0xa1, 6]) })
  return Buffer.concat([nodes, Buffer.alloc(16), data, Buffer.from('\xab\xcd\xefMaxMind.com', 'latin1'), metadata])
}

test('the offline reader resolves IPv4, mapped IPv4 and IPv6 from MMDB records', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'naijei-mmdb-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'tiny.mmdb')
  for (const bits of [24, 28, 32]) {
    writeFileSync(file, tinyDb(bits))
    const lookup = openCityLookup(file)
    assert.ok(lookup)
    for (const ip of ['1.2.3.4', '::ffff:1.2.3.4', '::ffff:102:304', 'a001::1']) {
      assert.deepEqual(lookup(ip), { city: 'Ithaca', region: 'New York', country: 'United States' })
    }
    for (const ip of ['192.0.2.1', '2001:db8::1', 'not an IP']) assert.equal(lookup(ip), undefined)
  }
  writeFileSync(file, 'not an MMDB')
  assert.equal(openCityLookup(file), undefined)
})
