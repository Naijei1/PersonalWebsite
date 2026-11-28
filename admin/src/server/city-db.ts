import { readFileSync } from 'node:fs'
import { isIP } from 'node:net'

export type Place = { city: string; region: string; country: string }
export type CityLookup = (ip: string) => Place | undefined

type Value = string | number | boolean | Buffer | Value[] | { [key: string]: Value }
const MARKER = Buffer.from('\xab\xcd\xefMaxMind.com', 'latin1')

// The MMDB format is shared by several publishers. DB-IP supplies the records.
class Reader {
  private readonly nodes: number
  private readonly bits: number
  private readonly nodeBytes: number
  private readonly dataStart: number
  private readonly version: number
  private readonly ipv4Start: number

  constructor(private readonly bytes: Buffer) {
    const marker = bytes.lastIndexOf(MARKER)
    if (marker < 0) throw new Error('MMDB metadata missing')
    const [metadata] = this.decode(marker + MARKER.length, marker + MARKER.length)
    this.nodes = Number(field(metadata, 'node_count'))
    this.bits = Number(field(metadata, 'record_size'))
    this.version = Number(field(metadata, 'ip_version'))
    this.nodeBytes = this.bits / 4
    this.dataStart = this.nodes * this.nodeBytes + 16
    if (!Number.isSafeInteger(this.nodes) || this.nodes < 1 || ![24, 28, 32].includes(this.bits)
      || ![4, 6].includes(this.version) || this.dataStart > marker) throw new Error('Invalid MMDB metadata')

    let node = 0
    if (this.version === 6) {
      for (let bit = 0; bit < 96 && node < this.nodes; bit++) node = this.child(node, 0)
    }
    this.ipv4Start = node
  }

  lookup(ip: string): Place | undefined {
    const address = addressBytes(ip)
    if (!address || (address.length === 16 && this.version === 4)) return
    let node = address.length === 4 ? this.ipv4Start : 0
    for (let bit = 0; bit < address.length * 8 && node < this.nodes; bit++) {
      node = this.child(node, (address[bit >> 3] >> (7 - bit % 8)) & 1)
    }
    if (node <= this.nodes) return
    const offset = node - this.nodes + this.dataStart - 16
    if (offset < this.dataStart) return
    const [record] = this.decode(offset, this.dataStart)
    const subdivisions = field(record, 'subdivisions')
    const country = field(record, 'country') ?? field(record, 'registered_country')
    const iso = field(country, 'iso_code')
    return {
      city: englishName(field(record, 'city')),
      region: englishName(Array.isArray(subdivisions) ? subdivisions[0] : undefined),
      country: englishName(country) || (typeof iso === 'string' ? iso : ''),
    }
  }

  private child(node: number, side: number): number {
    const start = node * this.nodeBytes
    if (this.bits === 28) {
      const middle = this.bytes[start + 3]
      const high = side === 0 ? middle >> 4 : middle & 15
      return high * 0x1000000 + this.bytes.readUIntBE(start + side * 4, 3)
    }
    const width = this.bits / 8
    return this.bytes.readUIntBE(start + side * width, width)
  }

  private decode(start: number, base: number, depth = 0): [Value, number] {
    if (depth > 32) throw new Error('MMDB record too deep')
    let offset = start
    const control = this.bytes.readUInt8(offset++)
    let type = control >> 5
    let size = control & 31
    if (type === 0) type = this.bytes.readUInt8(offset++) + 7
    if (type === 1) {
      const width = (size >> 3) + 1
      const prefix = width === 4 ? 0 : (size & 7) * 2 ** (width * 8)
      const bias = [0, 0, 2048, 526336, 0][width]
      const pointer = prefix + this.bytes.readUIntBE(offset, width) + bias
      return [this.decode(base + pointer, base, depth + 1)[0], offset + width]
    }
    if (size >= 29) {
      const width = size - 28
      size = [0, 29, 285, 65821][width] + this.bytes.readUIntBE(offset, width)
      offset += width
    }
    if (type === 14) return [size !== 0, offset]
    if (offset + size > this.bytes.length) throw new Error('Truncated MMDB record')
    if (type === 7 || type === 11) {
      const values: Value[] = []
      const entries: Record<string, Value> = Object.create(null)
      for (let index = 0; index < size; index++) {
        if (type === 7) {
          const [key, next] = this.decode(offset, base, depth + 1)
          if (typeof key !== 'string') throw new Error('Invalid MMDB key')
          const [value, end] = this.decode(next, base, depth + 1)
          entries[key] = value
          offset = end
        } else {
          const [value, next] = this.decode(offset, base, depth + 1)
          values.push(value)
          offset = next
        }
      }
      return [type === 7 ? entries : values, offset]
    }
    const end = offset + size
    switch (type) {
      case 2: return [this.bytes.toString('utf8', offset, end), end]
      case 3: return [this.bytes.readDoubleBE(offset), end]
      case 5:
      case 6:
      case 8: return [size ? this.bytes.readUIntBE(offset, size) : 0, end]
      case 15: return [this.bytes.readFloatBE(offset), end]
      default: return [this.bytes.subarray(offset, end), end]
    }
  }
}

function field(value: Value | undefined, key: string): Value | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value) && !Buffer.isBuffer(value)) return value[key]
}

function englishName(value: Value | undefined): string {
  const name = field(field(value, 'names'), 'en')
  return typeof name === 'string' ? name : ''
}

function addressBytes(ip: string): Buffer | undefined {
  const version = isIP(ip)
  if (version === 4) return Buffer.from(ip.split('.').map(Number))
  if (version !== 6 || ip.includes('%')) return
  let address = ip
  if (ip.includes('.')) {
    const split = ip.lastIndexOf(':') + 1
    const tail = Buffer.from(ip.slice(split).split('.').map(Number))
    address = `${ip.slice(0, split)}${tail.readUInt16BE(0).toString(16)}:${tail.readUInt16BE(2).toString(16)}`
  }
  const [start, end] = address.split('::')
  const left = start ? start.split(':') : []
  const right = end ? end.split(':') : []
  const words = end === undefined ? left : [...left, ...Array<string>(8 - left.length - right.length).fill('0'), ...right]
  const bytes = Buffer.alloc(16)
  words.forEach((word, i) => bytes.writeUInt16BE(parseInt(word, 16), i * 2))
  if (bytes.subarray(0, 12).equals(Buffer.from('00000000000000000000ffff', 'hex'))) return bytes.subarray(12)
  return bytes
}

export function openCityLookup(file: string | null): CityLookup | undefined {
  if (!file) return
  try {
    const reader = new Reader(readFileSync(file))
    return (ip) => reader.lookup(ip)
  } catch {
    return undefined
  }
}
