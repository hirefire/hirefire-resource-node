import { rqt } from "./strategy"

export interface Bucket {
  sum: number
  count: number
}

export type Series = Record<string, Bucket | number>

export type Metrics = Record<string, Record<string, Series>>

const EMPTY_BUCKET: Readonly<Bucket> = Object.freeze({ sum: 0, count: 0 })

export class MetricsBuffer {
  static SAMPLE_COUNT_LIMIT = 1_000_000

  private _metrics: Metrics
  private readonly _ttl: number
  onRequest: (() => void) | null
  requestSecond: number | null

  constructor(ttl = 60) {
    this._metrics = Object.create(null)
    this._ttl = ttl
    this.onRequest = null
    this.requestSecond = null
  }

  sample(name: string, strategy: string, value: number): void {
    if (typeof value !== "number" || !Number.isFinite(value)) return

    const timestamp = Math.floor(Date.now() / 1000)
    const series = this._seriesFor(name, strategy)
    prune(series, timestamp, this._ttl)
    if (rqt(strategy)) {
      let bucket = series[timestamp] as Bucket | undefined
      if (!bucket) {
        bucket = { sum: 0, count: 0 }
        series[timestamp] = bucket
      }
      if (bucket.count >= MetricsBuffer.SAMPLE_COUNT_LIMIT) return
      bucket.sum += value
      bucket.count += 1
      this.requestSecond = timestamp
      this.onRequest?.()
    } else {
      series[timestamp] = value
    }
  }

  flush(): Metrics {
    const metrics = this._metrics
    this._metrics = Object.create(null)
    return metrics
  }

  discard(): void {
    this._metrics = Object.create(null)
  }

  repopulate(name: string, strategy: string, data: Series): void {
    if (!rqt(strategy)) return

    const now = Math.floor(Date.now() / 1000)
    let series: Series | null = null
    for (const [second, { sum, count }] of Object.entries(
      data as Record<string, Bucket>,
    )) {
      if (Number(second) < now - this._ttl || count <= 0) continue

      series ??= this._seriesFor(name, strategy)
      const existing = (series[second] as Bucket | undefined) ?? EMPTY_BUCKET
      series[second] = clampRqt(existing.sum + sum, existing.count + count)
    }
    if (series) prune(series, now, this._ttl)
  }

  absorb(data: Metrics): void {
    for (const [name, strategies] of Object.entries(data)) {
      for (const [strategy, values] of Object.entries(strategies)) {
        if (rqt(strategy)) {
          this.repopulate(name, strategy, values)
        } else {
          Object.assign(this._seriesFor(name, strategy), values)
        }
      }
    }
  }

  private _seriesFor(name: string, strategy: string): Series {
    if (!this._metrics[name]) this._metrics[name] = Object.create(null)
    if (!this._metrics[name]![strategy])
      this._metrics[name]![strategy] = Object.create(null)
    return this._metrics[name]![strategy]!
  }
}

function clampRqt(sum: number, count: number): Bucket {
  if (count > MetricsBuffer.SAMPLE_COUNT_LIMIT) {
    const mean = sum / count
    return {
      sum: mean * MetricsBuffer.SAMPLE_COUNT_LIMIT,
      count: MetricsBuffer.SAMPLE_COUNT_LIMIT,
    }
  }
  return { sum, count }
}

function prune(buckets: Series, now: number, ttl: number): void {
  const seconds = Object.keys(buckets)
  if (seconds.length <= ttl + 5) return

  for (const second of seconds) {
    if (Number(second) < now - ttl) delete buckets[second]
  }
}
