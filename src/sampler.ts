import type Configuration = require("./configuration")
import type { Level } from "./log"
import type { PlanEntry } from "./plan/entry"
import type { Trace } from "./probe"
import { Plan } from "./plan"
import { Entry } from "./plan/entry"
import { Probe } from "./probe"
import { sampleRound } from "./sample_round"
import { safeLog, Once, formatError, quote, verbose } from "./log"
import { coerceSample, formatSampleValue } from "./sample"
import { WRK } from "./strategy"

type Live = () => boolean

export class Sampler {
  private readonly _configuration: Configuration
  private readonly _once: Once

  constructor(configuration: Configuration) {
    this._configuration = configuration
    this._once = new Once(configuration)
  }

  canSample(plan: PlanEntry[]): boolean {
    return (
      this._configuration.jobQueues.any() ||
      plan.some((raw) => new Entry(raw).sampleable)
    )
  }

  async round(plan: PlanEntry[], live: Live): Promise<Trace> {
    const probe = Probe.start()
    await sampleRound.run(new Map(), async () => {
      for (const raw of plan) {
        if (!live()) break

        await probe.measure(raw, () => this._sample(raw, live))
      }
    })
    if (verbose()) probe.logTo(this._configuration.logger)
    return probe.finish()
  }

  private async _sample(raw: PlanEntry, live: Live): Promise<void> {
    try {
      const entry = new Entry(raw)
      if (entry.problem) {
        this._once.log(
          "error",
          entry.problem,
          () => `[HireFire] ${entry.problemMessage}`,
          entry.key,
        )
      } else if (entry.local) {
        await this._sampleLocal(entry, live)
      } else {
        await this._sampleAdapter(entry, live)
      }
    } catch (error) {
      this._log(
        "error",
        `Plan sampler for ${quote(raw.name)} raised ${formatError(error)}`,
      )
    }
  }

  private async _sampleLocal(entry: Entry, live: Live): Promise<void> {
    const jobQueues = this._configuration.jobQueues
    const jobQueue = jobQueues.findByName(entry.name)
    if (jobQueue) {
      await this._record("The sampler", entry.name, entry.strategy, live, () =>
        jobQueue.sample(),
      )
    } else if (jobQueues.any()) {
      this._once.log(
        "warn",
        "no_local_sampler",
        () =>
          `[HireFire] No config.dyno sampler is named ${quote(
            entry.name,
          )}, so this process samples nothing for it. Check the name, ` +
          "or select a Worker Library for it in the HireFire UI.",
        entry.name,
      )
    }
  }

  private async _sampleAdapter(entry: Entry, live: Live): Promise<void> {
    const name = quote(entry.name)
    if (this._configuration.jobQueues.findByName(entry.name)) {
      this._once.log(
        "warn",
        "plan_override",
        () =>
          `[HireFire] A Worker Library is configured for ${name} in the HireFire UI, so ` +
          `config.dyno(${name}) with a local sampler is ignored. You can ` +
          "remove that local configuration. The Worker Library is used instead.",
        entry.name,
      )
    }
    const source = entry.source()
    if (source) {
      this._once.log(
        "info",
        "plan_source",
        () =>
          `[HireFire] Plan samples for ${quote(entry.adapter)} read ${source}.`,
        `${entry.adapter}\0${source}`,
      )
    }
    if (entry.truncated) {
      this._once.log(
        "error",
        "queues_truncated",
        () =>
          `[HireFire] Plan queue list for ${name} truncated to ${Plan.MAX_QUEUES} names.`,
        entry.name,
      )
    }

    await this._record("Plan sampler", entry.name, entry.strategy, live, () =>
      entry.call(),
    )
    if (entry.samplesWorking && live()) {
      await this._record("Plan working sampler", entry.name, WRK, live, () =>
        entry.working(),
      )
    }
  }

  private async _record(
    label: string,
    name: string,
    strategy: string,
    live: Live,
    sample: () => Promise<unknown>,
  ): Promise<void> {
    try {
      const value = await sample()
      if (!live()) return

      const number = coerceSample(value)
      if (number !== null) {
        this._configuration.buffer.sample(name, strategy, number)
      } else {
        this._log(
          "error",
          `${label} for ${quote(name)} returned ` +
            `${formatSampleValue(value)}, expected a non-negative number. ` +
            "Sample dropped.",
        )
      }
    } catch (error) {
      this._log(
        "error",
        `${label} for ${quote(name)} raised ${formatError(error)}`,
      )
    }
  }

  private _log(level: Level, message: string): void {
    safeLog(this._configuration.logger, level, `[HireFire] ${message}`)
  }
}
