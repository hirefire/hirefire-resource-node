import type { Bucket, Metrics, Series } from "../buffer"
import type { Trace } from "../probe"
import { RQT, rqt } from "../strategy"

type Leaf = number | [] | [mean: number, count: number]

type Leaves = Record<string, Leaf>

export interface Entry {
  name: string
  metrics: Record<string, Leaves>
  sample_trace?: Trace
}

interface Window {
  liveness: string | null | undefined
  since: number | null
  until: number | undefined
  trace: Trace | null
}

type Omitted = (name: string, strategy: string) => void

export const RQT_BACKFILL_LIMIT = 60
export const METRIC_VALUE_LIMIT = 1e15
const EMPTY_BUCKET: Bucket = Object.freeze({ sum: 0, count: 0 })

export function build(
  data: Metrics,
  { liveness, since, until, trace }: Window,
  omitted: Omitted,
): { entries: Entry[]; watermark: number | null } {
  const series = new Map<string, Record<string, Series>>()
  let watermark: number | null = null

  if (liveness) {
    const now = Math.floor(Date.now() / 1000)
    const claimed = claim(data[liveness]?.[RQT], since, until, now)
    series.set(liveness, { [RQT]: claimed })
    const seconds = Object.keys(claimed).map(Number)
    if (seconds.length > 0) {
      const latest = Math.max(...seconds)
      watermark =
        since == null ? latest : Math.max(latest, Math.min(since, now))
    }
  }

  for (const [name, strategies] of Object.entries(data)) {
    if (!series.has(name)) series.set(name, {})
    for (const [strategy, buckets] of Object.entries(strategies)) {
      series.get(name)![strategy] ??= buckets
    }
  }

  const entries: Entry[] = []
  for (const [name, strategies] of series) {
    const metrics: Record<string, Leaves> = {}
    for (const [strategy, buckets] of Object.entries(strategies)) {
      const leaves = encode(name, strategy, buckets, omitted)
      if (Object.keys(leaves).length > 0) metrics[strategy] = leaves
    }
    if (Object.keys(metrics).length > 0) entries.push({ name, metrics })
  }

  if (trace && entries.length > 0) entries[0]!.sample_trace = trace
  return { entries, watermark }
}

export function traced(entries: Entry[]): boolean {
  return Object.hasOwn(entries[0]!, "sample_trace")
}

export function withoutTrace(entries: Entry[]): Entry[] {
  const { sample_trace: _trace, ...first } = entries[0]!
  return [first, ...entries.slice(1)]
}

function claim(
  buckets: Series | undefined,
  since: number | null,
  until: number | undefined,
  now: number,
): Series {
  const last = until == null ? now : Math.min(until, now)
  const next = since == null ? last : since + 1
  const from = Math.min(Math.max(next, now - RQT_BACKFILL_LIMIT), now)
  const claimed: Series = { ...buckets }
  for (let second = from; second <= last; second++) {
    claimed[second] ??= EMPTY_BUCKET
  }
  return claimed
}

function encode(
  name: string,
  strategy: string,
  buckets: Series,
  omitted: Omitted,
): Leaves {
  const leaves: Leaves = {}
  for (const [second, bucket] of Object.entries(buckets)) {
    const leaf = rqt(strategy)
      ? rqtLeaf(bucket as Bucket)
      : valueLeaf(bucket as number)
    if (leaf === null) omitted(name, strategy)
    else leaves[second] = leaf
  }
  return leaves
}

function rqtLeaf({ sum, count }: Bucket): Leaf | null {
  if (count === 0) return []

  const mean = valueLeaf(sum / count)
  return mean === null ? null : [mean, count]
}

function valueLeaf(value: number): number | null {
  return value >= 0 && value <= METRIC_VALUE_LIMIT ? value : null
}
