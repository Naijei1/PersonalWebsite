import { eachDay } from '../shared/range.js'
import { TRACKING_STARTED, type VisitorData } from '../shared/visitors.js'

const shortDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
const width = 640
const height = 224
const left = 34
const right = 614
const top = 24
const bottom = 177

type Coordinate = { day: string; value: number | undefined; x: number; y: number }

export default function Chart({ range, trend, label }: { range: { from: string; to: string }; trend: VisitorData['trend']; label: string }) {
  const days = eachDay(range.from, range.to)
  const actual = new Map(trend.filter(({ day }) => day >= TRACKING_STARTED).map(({ day, visitors }) => [day, visitors]))
  const peak = Math.max(1, ...actual.values())
  const stride = (right - left) / (days.length === 1 ? 1 : days.length - 0.3)
  const coords = days.map((day, index): Coordinate => {
    const value = actual.get(day)
    const x = days.length === 1 ? (left + right) / 2 : left + stride * (index + 0.5)
    return { day, value, x, y: bottom - ((value ?? 0) / peak) * (bottom - top) }
  })
  const segments: Coordinate[][] = []
  let connected: Coordinate[] | undefined
  for (const point of coords) {
    if (point.value === undefined) {
      connected = undefined
      continue
    }
    if (!connected) {
      connected = []
      segments.push(connected)
    }
    connected.push(point)
  }
  if (segments.length === 0) return <p className="analytics-note">Daily counts are unavailable.</p>

  const lastIndex = coords.length - 1
  const tickIndexes = new Set(coords.length <= 7 ? coords.map((_, i) => i) : [0, Math.floor(lastIndex / 2), lastIndex])
  return (
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label} className="analytics-chart">
      <desc>{coords.map(({ day, value }) => `${day}: ${value ?? 'no data'}`).join('. ')}</desc>
      <path d={`M${left} ${top} V${bottom} H${right + 4}`} className="analytics-chart-axis" fill="none" />
      <text x={left - 8} y={top + 4} textAnchor="end">{peak}</text>
      <text x={left - 8} y={bottom + 4} textAnchor="end">0</text>
      {segments.map((segment) => {
        const first = segment[0]
        const last = segment[segment.length - 1]
        const line = segment.map(({ x, y }, i) => `${i === 0 ? 'M' : 'L'}${x} ${y}`).join(' ')
        return (
          <g key={first.day}>
            <path d={`${line} L${last.x} ${bottom} H${first.x} Z`} fill="currentColor" opacity="0.12" />
            <path d={line} fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinejoin="round" />
            {(days.length <= 14 || segment.length === 1) && segment.map(({ day, x, y }) => <circle key={day} cx={x} cy={y} r="3.5" fill="currentColor" />)}
          </g>
        )
      })}
      {[...tickIndexes].map((index) => {
        const { day, x } = coords[index]
        const showMonth = coords.length > 7 || index === lastIndex || (index > 0 && day.endsWith('-01'))
        return <text key={day} x={x} y={bottom + 27} textAnchor="middle">
          {showMonth ? shortDate.format(new Date(`${day}T00:00:00Z`)) : Number(day.slice(-2))}
        </text>
      })}
    </svg>
  )
}
