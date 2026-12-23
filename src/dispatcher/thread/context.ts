import type { MessagePort } from "worker_threads"
import type { Metrics } from "../../buffer"
import type { Level } from "../../log"
import type { Trace } from "../../probe"
import type { SendTarget } from "../sender"
import { MetricsBuffer } from "../../buffer"
import { CPU } from "../../source/cpu"

export interface State {
  second: number
  token: string | null
  liveness: string | null
  cpu: string[]
  tracing: boolean
  dataUrl: string | undefined
  verbose: string | undefined
}

interface Tick {
  type: "tick"
  data: Metrics
  state: State
}

export type ToThread =
  | Tick
  | { type: "trace"; trace: Trace }
  | { type: "stop"; seconds: number }

export type FromThread =
  | { type: "log"; level: Level; message: string }
  | { type: "plain_http"; host: string }
  | { type: "stopped" }

const ENVIRONMENT = {
  dataUrl: "HIREFIRE_DATA_URL",
  verbose: "HIREFIRE_VERBOSE",
} as const

export class Context implements SendTarget {
  readonly buffer: MetricsBuffer
  private readonly _port: MessagePort
  private _state: Partial<State>
  private _cpu: CPU | null
  readonly logger: Record<Level, (message: string) => void>

  constructor(port: MessagePort) {
    this.buffer = new MetricsBuffer()
    this._port = port
    this._state = {}
    this._cpu = null
    const post = (level: Level) => (message: string) =>
      port.postMessage({ type: "log", level, message } satisfies FromThread)
    this.logger = {
      info: post("info"),
      warn: post("warn"),
      error: post("error"),
    }
  }

  absorb({ data, state }: Tick): void {
    this._state = state
    for (const [key, name] of Object.entries(ENVIRONMENT) as [
      keyof typeof ENVIRONMENT,
      string,
    ][]) {
      if (state[key] == null) delete process.env[name]
      else process.env[name] = state[key]
    }
    this.buffer.absorb(data)
  }

  get token(): string | null | undefined {
    return this._state.token
  }

  get tracing(): boolean {
    return Boolean(this._state.tracing)
  }

  get httpName(): string | null | undefined {
    return this._state.liveness
  }

  get rqtEnabled(): boolean {
    return this._state.liveness != null
  }

  get rqtUntil(): number | undefined {
    return this._state.second
  }

  activeCpuSources(): CPU[] {
    const name = this._state.cpu?.[0]
    if (name == null) return []
    if (!this._cpu || this._cpu.name !== name)
      this._cpu = new CPU(name, this.buffer)
    return [this._cpu]
  }

  _warnPlainHttpDataUrlOnce(host: string): void {
    this._port.postMessage({ type: "plain_http", host } satisfies FromThread)
  }
}
