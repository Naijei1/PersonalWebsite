export const TRACKING_STARTED = '2026-11-20'

export type Ranking = { label: string; count: number }[]
export type Breakdown = 'locations' | 'referrers' | 'pages'
export type VisitorData = {
  visitors: number
  trend: { day: string; visitors: number }[]
} & Partial<Record<Breakdown, Ranking>>

export type VisitorError = 'not-configured' | 'unauthorized' | 'rate-limited' | 'unavailable'
export type VisitorReport = (
  | { status: 'ok' | 'stale'; data: VisitorData; incomplete?: boolean; missingSites?: string[]; summary?: string }
  | { status: VisitorError }
) & { cityLocations?: Ranking }
