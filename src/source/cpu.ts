import type { MetricsBuffer } from "../buffer"
import { Usage } from "./cpu/usage"
import Strategy = require("../strategy")

interface Reading {
  usage: number | null
  time: number
  source: string | null
}

export class CPU {
  private readonly _name: string
  private readonly _buffer: MetricsBuffer
  private _last: Partial<Reading>

  constructor(name: string, buffer: MetricsBuffer) {
    this._name = String(name)
    this._buffer = buffer
    this._last = { source: null }
  }

  get name(): string {
    return this._name
  }

  sample(): null | undefined {
    const time = performance.now() / 1000.0
    const { seconds: usage, source } = Usage.reading()

    const last = this._last
    this._last = { usage, time, source }

    if (usage === null || source !== last.source) return null

    const elapsedDelta = time - last.time!
    const usageDelta = usage - last.usage!

    if (elapsedDelta <= 0 || usageDelta < 0) return null

    const available = Usage.availableCpus()
    if (available === null || available <= 0) return null

    const coresUsed = usageDelta / elapsedDelta
    const percentage = clamp((coresUsed / available) * 100.0, 0.0, 100.0)

    this._buffer.sample(this._name, Strategy.CPU, round2(percentage))
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

function round2(value: number): number {
  return Math.round(value * 100) / 100
}
