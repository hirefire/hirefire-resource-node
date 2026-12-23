import type { Adapter } from "./adapter"
import Env = require("../env")
import { quote } from "../log"
import { Plan } from "../plan"
import { JQL, JQS } from "../strategy"

export interface PlanEntry {
  name: string
  strategy: string
  adapter?: string
  queues?: unknown
  options?: unknown
}

type Problem =
  | "unknown_strategy"
  | "unknown_adapter"
  | "unloaded_adapter"
  | "missing_package"
  | "unsupported_strategy"
  | "queues_not_a_list"
  | "no_valid_queues"

interface Details {
  name: string
  strategy: string
  adapter: string
  packages: string
  count: number
}

const METHODS: Record<string, "jobQueueLatency" | "jobQueueSize"> = {
  [JQL]: "jobQueueLatency",
  [JQS]: "jobQueueSize",
}

const PROBLEMS: Record<Problem, (details: Details) => string> = {
  unknown_strategy: ({ strategy, name }) =>
    `Unknown plan strategy ${strategy} for ${name}. Entry skipped.`,
  unknown_adapter: ({ adapter, name }) =>
    `Unknown plan adapter ${adapter} for ${name}. Entry skipped.`,
  unloaded_adapter: ({ adapter, name }) =>
    `Plan adapter ${adapter} for ${name} is not loaded in this process. Entry skipped.`,
  missing_package: ({ adapter, name, packages, count }) =>
    `Plan adapter ${adapter} for ${name} reads its queues through ${packages}, ` +
    `which this process cannot load. Add ${
      count > 1 ? "them" : "it"
    } to the app. Entry skipped.`,
  unsupported_strategy: ({ adapter, strategy, name }) =>
    `Plan adapter ${adapter} does not support strategy ${strategy} for ${name}. Entry skipped.`,
  queues_not_a_list: ({ name }) =>
    `Plan queues for ${name} must be an array. Entry skipped.`,
  no_valid_queues: ({ name }) =>
    `Plan queue list for ${name} had no valid names. Entry skipped.`,
}

export class Entry {
  private readonly _raw: PlanEntry
  readonly name: string
  readonly strategy: string
  readonly adapter: string
  private readonly _adapter: Adapter | null
  private readonly _validQueues: string[]
  private _missing: string[]
  readonly problem: Problem | null

  constructor(raw: PlanEntry) {
    this._raw = raw
    this.name = raw.name
    this.strategy = raw.strategy
    this.adapter = raw.adapter ?? ""
    this._adapter = Plan.adapter(this.adapter)
    this._validQueues = validQueues(raw.queues)
    this._missing = []
    this.problem = this.local ? this._localProblem() : this._adapterProblem()
  }

  get local(): boolean {
    return this.adapter === ""
  }

  get sampleable(): boolean {
    return !this.local && this.problem === null
  }

  get problemMessage(): string {
    return PROBLEMS[this.problem!]({
      name: quote(this.name),
      strategy: quote(this.strategy),
      adapter: quote(this.adapter),
      packages: this._missing.map(quote).join(" and "),
      count: this._missing.length,
    })
  }

  get key(): string {
    return [this.name, this.adapter, this.strategy].join("\0")
  }

  get queues(): string[] {
    return this._validQueues.slice(0, Plan.MAX_QUEUES)
  }

  get truncated(): boolean {
    return this._validQueues.length > Plan.MAX_QUEUES
  }

  get samplesWorking(): boolean {
    return (
      typeof this._adapter!.macro.jobQueueWorking === "function" &&
      (this.strategy === JQL || this._options().skipWorking === true)
    )
  }

  call(): Promise<number> {
    return this._adapter!.macro[METHODS[this.strategy]!](...this.queues, {
      ...this._options(),
      ...this._adapter!.connectionOptions(),
    })
  }

  source(): string | null {
    return this._adapter!.source(this._adapter!.connectionOptions())
  }

  working(): Promise<number> {
    return this._adapter!.macro.jobQueueWorking!(
      ...this.queues,
      this._adapter!.connectionOptions(),
    )
  }

  private _localProblem(): Problem | null {
    return Object.hasOwn(METHODS, this.strategy) ? null : "unknown_strategy"
  }

  private _adapterProblem(): Problem | null {
    if (!this._adapter) return "unknown_adapter"
    if (!this._adapter.libraryLoaded()) {
      this._missing = this._adapter.missingDrivers()
      return this._missing.length > 0 ? "missing_package" : "unloaded_adapter"
    }
    if (!this._adapter.supports(this.strategy)) return "unsupported_strategy"

    const listed = this._raw.queues
    if (listed != null && !Array.isArray(listed)) return "queues_not_a_list"
    if (this._validQueues.length === 0 && listed != null && listed.length > 0) {
      return "no_valid_queues"
    }
    return null
  }

  private _options(): { skipWorking?: boolean } {
    return this._adapter!.options(
      this.strategy,
      this._raw.options as { skip_working?: unknown } | null | undefined,
    )
  }
}

function validQueues(queues: unknown): string[] {
  if (!Array.isArray(queues)) return []

  return queues
    .map(Env.clean)
    .filter(
      (name): name is string =>
        name !== null && Buffer.byteLength(name) <= Plan.MAX_QUEUE_NAME_BYTES,
    )
}
