import type Configuration = require("./configuration")
import type { PlanEntry } from "./plan/entry"
import { oneLine, quote, safeLog } from "./log"

interface Operation {
  adapter: string | null
  strategy: string
  queues: string[]
  options: unknown
  ms: number
}

export interface Trace {
  wave_ms: number
  ops: Operation[]
}

const MAX_DEPTH = 16

function elapsedMs(from: number): number {
  return Math.round((performance.now() - from) * 1000) / 1000
}

function safeText(value: unknown): string | null {
  if (typeof value === "string") return value
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value)
  }
  return null
}

function safeQueues(queues: unknown): string[] {
  if (!Array.isArray(queues)) return []

  const names: string[] = []
  for (const queue of queues as unknown[]) {
    const text = safeText(queue)
    if (text !== null) names.push(text)
  }
  return names
}

function sanitize(
  value: unknown,
  depth = 0,
  seen = new Set<object>(),
): unknown {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "string"
  ) {
    return value
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null
  }
  if (typeof value !== "object" || depth >= MAX_DEPTH || seen.has(value)) {
    return null
  }

  seen.add(value)
  try {
    if (Array.isArray(value)) {
      return Array.from(value as unknown[], (item) =>
        sanitize(item, depth + 1, seen),
      )
    }

    const copy = {}
    for (const [key, item] of Object.entries(
      value as Record<string, unknown>,
    )) {
      Object.defineProperty(copy, key, {
        value: sanitize(item, depth + 1, seen),
        enumerable: true,
        writable: true,
        configurable: true,
      })
    }
    return copy
  } finally {
    seen.delete(value)
  }
}

export class Probe {
  static MAX_DEPTH = MAX_DEPTH

  private readonly _start: number
  private readonly _ops: Operation[]
  private _payload: Trace | null

  static start(): Probe {
    return new Probe()
  }

  constructor() {
    this._start = performance.now()
    this._ops = []
    this._payload = null
  }

  async measure<Result>(
    entry: PlanEntry,
    fn: () => Promise<Result>,
  ): Promise<Result> {
    const opStart = performance.now()
    const result = await fn()
    this.record(entry, elapsedMs(opStart))
    return result
  }

  record(entry: PlanEntry, ms: number): void {
    this._payload = null
    const adapter = entry?.adapter
    const options = entry?.options
    this._ops.push({
      adapter: adapter === "" || adapter == null ? null : adapter,
      strategy: safeText(entry?.strategy) ?? "",
      queues: safeQueues(entry?.queues),
      options:
        options && typeof options === "object" && !Array.isArray(options)
          ? sanitize(options)
          : {},
      ms: Math.round(Number(ms) * 1000) / 1000,
    })
  }

  finish(): Trace {
    if (this._payload == null) {
      this._payload = {
        wave_ms: elapsedMs(this._start),
        ops: this._ops.map((op) => ({ ...op, queues: [...op.queues] })),
      }
    }
    return this._payload
  }

  logTo(logger: Configuration.Logger | null): void {
    const payload = this.finish()
    safeLog(
      logger,
      "info",
      `[HireFire] sample_job_queues wave_ms=${payload.wave_ms} ops=${payload.ops.length}`,
    )
    for (const op of payload.ops) {
      const queues = oneLine(op.queues.join(","))
      safeLog(
        logger,
        "info",
        `[HireFire] sample adapter=${quote(op.adapter)} strategy=${oneLine(
          op.strategy,
        )} queues=${queues} ms=${op.ms}`,
      )
    }
  }
}
