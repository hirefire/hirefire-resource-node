import { Adapter } from "./plan/adapter"
import { JQL, JQS } from "./strategy"

type SampleRedis = typeof import("./macro/helpers/sample_redis")

type PgBossConnection = typeof import("./macro/helpers/pg_boss_connection")

type MissingDrivers = [name: string, library: string, missing: string[]]

export const Plan = {
  ADAPTERS: {
    bull: new Adapter({
      macro: () => require("./macro/bull") as typeof import("./macro/bull"),
      packages: ["bull", "ioredis"],
      strategies: [JQS],
      environment: {
        connection: "HIREFIRE_BULL_URL",
        prefix: "HIREFIRE_BULL_PREFIX",
      },
      source: (options) =>
        (require("./macro/helpers/sample_redis") as SampleRedis).source(
          options,
        ),
    }),
    bullmq: new Adapter({
      macro: () => require("./macro/bullmq") as typeof import("./macro/bullmq"),
      packages: ["bullmq", "ioredis"],
      strategies: [JQS],
      environment: {
        connection: "HIREFIRE_BULLMQ_URL",
        prefix: "HIREFIRE_BULLMQ_PREFIX",
      },
      source: (options) =>
        (require("./macro/helpers/sample_redis") as SampleRedis).source(
          options,
        ),
    }),
    pg_boss: new Adapter({
      macro: () =>
        require("./macro/pg_boss") as typeof import("./macro/pg_boss"),
      packages: ["pg-boss", "pg"],
      strategies: [JQL, JQS],
      environment: {
        connection: "HIREFIRE_PG_BOSS_URL",
        schema: "HIREFIRE_PG_BOSS_SCHEMA",
      },
      source: (options) =>
        (
          require("./macro/helpers/pg_boss_connection") as PgBossConnection
        ).source(options),
    }),
  } as Record<string, Adapter>,

  MAX_QUEUES: 64,
  MAX_QUEUE_NAME_BYTES: 128,

  adapter(name: string): Adapter | null {
    return Object.hasOwn(this.ADAPTERS, name) ? this.ADAPTERS[name]! : null
  },

  anyLibraryLoaded(): boolean {
    return Object.values(this.ADAPTERS).some((adapter) =>
      adapter.libraryLoaded(),
    )
  },

  missingDrivers(): MissingDrivers[] {
    return Object.entries(this.ADAPTERS)
      .map(
        ([name, adapter]): MissingDrivers => [
          name,
          adapter.packages[0],
          adapter.missingDrivers(),
        ],
      )
      .filter(([, , missing]) => missing.length > 0)
  },
}
