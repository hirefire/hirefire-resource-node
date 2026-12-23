const { planAdapter, withEnv } = require("./support")
const { Plan } = require("../dist/plan")

describe("Plan", () => {
  function replaceAdapters(adapters) {
    for (const name of Object.keys(Plan.ADAPTERS)) delete Plan.ADAPTERS[name]
    Object.assign(Plan.ADAPTERS, adapters)
  }

  test("the adapters with their packages, their strategies, and their variables", () => {
    const table = Object.fromEntries(
      Object.entries(Plan.ADAPTERS).map(([name, adapter]) => [
        name,
        [adapter.packages, adapter.strategies, adapter.environment],
      ]),
    )

    expect(table).toEqual({
      bull: [
        ["bull", "ioredis"],
        ["jqs"],
        {
          connection: "HIREFIRE_BULL_URL",
          prefix: "HIREFIRE_BULL_PREFIX",
        },
      ],
      bullmq: [
        ["bullmq", "ioredis"],
        ["jqs"],
        {
          connection: "HIREFIRE_BULLMQ_URL",
          prefix: "HIREFIRE_BULLMQ_PREFIX",
        },
      ],
      pg_boss: [
        ["pg-boss", "pg"],
        ["jql", "jqs"],
        {
          connection: "HIREFIRE_PG_BOSS_URL",
          schema: "HIREFIRE_PG_BOSS_SCHEMA",
        },
      ],
    })
  })

  test("every planned adapter takes the strategies and options the server sends", () => {
    const sizeOnly = ["bull", "bullmq"]

    for (const [name, adapter] of Object.entries(Plan.ADAPTERS)) {
      expect(adapter.supports("jqs")).toBe(true)
      expect(adapter.supports("jql")).toBe(!sizeOnly.includes(name))
      expect(typeof adapter.macro.jobQueueSize).toBe("function")
      expect(typeof adapter.macro.jobQueueLatency).toBe("function")
      expect(typeof adapter.macro.jobQueueWorking).toBe("function")
      expect(adapter.options("jqs", { skip_working: true })).toEqual({
        skipWorking: true,
      })
      expect(adapter.options("jqs", {})).toEqual({})
      expect(adapter.options("jql", { skip_working: true })).toEqual({})
    }
  })

  test("each planned adapter names the address its samples read, without credentials", async () => {
    const clear = Object.fromEntries(
      [
        "HIREFIRE_BULL_URL",
        "HIREFIRE_BULLMQ_URL",
        "HIREFIRE_PG_BOSS_URL",
        "DATABASE_URL",
        "REDIS_TLS_URL",
        "REDIS_URL",
        "REDISTOGO_URL",
        "REDISCLOUD_URL",
        "OPENREDIS_URL",
      ].map((key) => [key, undefined]),
    )
    const source = (name) =>
      Plan.ADAPTERS[name].source(Plan.ADAPTERS[name].connectionOptions())
    await withEnv(clear, () => {
      expect(source("bull")).toBe("redis://localhost:6379/0")
      expect(source("pg_boss")).toBe("postgres://***@127.0.0.1:5432/postgres")

      process.env.REDIS_URL = "redis://:secret@fallback.example:6379"
      process.env.HIREFIRE_BULLMQ_URL =
        "rediss://user:secret@redis.example:6380/1?password=secret"
      process.env.DATABASE_URL = "postgres://u:p@db.example/app?sslmode=require"
      expect(source("bull")).toBe("redis://***@fallback.example:6379")
      expect(source("bullmq")).toBe("rediss://***@redis.example:6380/1")
      expect(source("pg_boss")).toBe("postgres://***@db.example/app")
      expect(Plan.ADAPTERS.bullmq.source({ connection: { host: "x" } })).toBe(
        null,
      )
      expect(Plan.ADAPTERS.pg_boss.source({ connection: { query() {} } })).toBe(
        null,
      )
    })
  })

  test("adapter returns the row of a known name and null for every other name", () => {
    expect(Plan.adapter("bullmq")).toBe(Plan.ADAPTERS.bullmq)
    expect(Plan.adapter("pg_boss")).toBe(Plan.ADAPTERS.pg_boss)
    for (const name of [
      "sidekiq",
      "",
      "constructor",
      "toString",
      "valueOf",
      "__proto__",
    ]) {
      expect(Plan.adapter(name)).toBeNull()
    }
  })

  test("a library counts as loaded when one adapter has its packages", () => {
    const absent = { packages: ["hirefire-no-such-package"] }

    replaceAdapters({})
    expect(Plan.anyLibraryLoaded()).toBe(false)

    replaceAdapters({ a: planAdapter({}, absent), b: planAdapter({}, absent) })
    expect(Plan.anyLibraryLoaded()).toBe(false)

    replaceAdapters({ a: planAdapter({}, absent), b: planAdapter({}) })
    expect(Plan.anyLibraryLoaded()).toBe(true)
  })

  test("missingDrivers lists each adapter whose library is installed without its driver", () => {
    replaceAdapters({
      ready: planAdapter({}, { packages: ["jest", "nock"] }),
      uninstalled: planAdapter(
        {},
        { packages: ["hirefire-no-such-package", "nock"] },
      ),
      pg_boss: planAdapter(
        {},
        { packages: ["jest", "hirefire-no-such-driver"] },
      ),
    })

    expect(Plan.missingDrivers()).toEqual([
      ["pg_boss", "jest", ["hirefire-no-such-driver"]],
    ])
  })
})
