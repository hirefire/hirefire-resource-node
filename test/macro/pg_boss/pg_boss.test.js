const { execFileSync } = require("child_process")
const path = require("path")
const { Pool } = require("pg")
const {
  jobQueueLatency,
  jobQueueSize,
  jobQueueWorking,
} = require("../../../dist/macro/pg_boss")
const { Plan } = require("../../../dist/plan")
const { withEnv } = require("../../support")
const {
  expectIntegerCount,
  expectLatencyNumber,
  planSample,
} = require("../helpers")

const SCHEMA = "hf_pg_boss_test"
const postgresURL =
  process.env.HIREFIRE_PG_BOSS_URL ||
  process.env.DATABASE_URL ||
  `postgres://postgres:postgres@127.0.0.1:${
    process.env.POSTGRES_PORT || "5432"
  }/postgres`

const sampleOpts = { connection: postgresURL, schema: SCHEMA }
const waitingOpts = { ...sampleOpts, skipWorking: true }
const setupScript = path.join(__dirname, "pg_boss_setup.mjs")
const fetchScript = path.join(__dirname, "pg_boss_fetch.mjs")
const pauseScript = path.join(__dirname, "pg_boss_pause.mjs")

async function hasColumn(pool, column, table = "job") {
  const { rows } = await pool.query(
    `SELECT 1
       FROM information_schema.columns
      WHERE table_schema = $1
        AND table_name = $2
        AND column_name = $3
      LIMIT 1`,
    [SCHEMA, table, column],
  )
  return rows.length > 0
}

async function setTimestamp(pool, id, column, relativeSeconds) {
  await pool.query(
    `UPDATE ${SCHEMA}.job
        SET ${column} = now() + ($2::text || ' seconds')::interval
      WHERE id = $1`,
    [id, String(relativeSeconds)],
  )
}

function installedPgBossVersion() {
  try {
    return require("pg-boss/package.json").version
  } catch {
    return null
  }
}

function versionAtLeast(version, major, minor) {
  if (!version) return false
  const [maj, min] = String(version)
    .split(".")
    .map((n) => parseInt(n, 10))
  if (!Number.isFinite(maj) || !Number.isFinite(min)) return false
  return maj > major || (maj === major && min >= minor)
}

async function insertJob(
  pool,
  { name, state = "created", startAfterSeconds = 0, blocked },
) {
  const cols = ["id", "name", "data", "state", "start_after"]
  const vals = [
    "gen_random_uuid()",
    "$1",
    "'{}'::jsonb",
    `$2::${SCHEMA}.job_state`,
    "now() + ($3::text || ' seconds')::interval",
  ]
  const params = [name, state, String(startAfterSeconds)]

  if (blocked !== undefined) {
    cols.push("blocked")
    vals.push("$4")
    params.push(blocked)
  }

  const { rows } = await pool.query(
    `INSERT INTO ${SCHEMA}.job (${cols.join(", ")})
     VALUES (${vals.join(", ")})
     RETURNING id::text AS id`,
    params,
  )
  return rows[0].id
}

async function jobStates(pool) {
  const hasBlocked = await hasColumn(pool, "blocked")
  const blockedSelect = hasBlocked ? "blocked" : "NULL::boolean AS blocked"
  const { rows } = await pool.query(
    `SELECT id::text AS id, name, state::text AS state,
            ${blockedSelect},
            EXTRACT(EPOCH FROM (now() - start_after))::float8 AS age_from_start_after,
            EXTRACT(EPOCH FROM (now() - created_on))::float8 AS age_from_created_on
       FROM ${SCHEMA}.job
      ORDER BY name, state, id`,
  )
  return rows
}

async function setPaused(pool, name, paused) {
  await pool.query(
    `UPDATE ${SCHEMA}.queue
        SET paused_on = CASE WHEN $2 THEN now() END
      WHERE name = $1`,
    [name, paused],
  )
}

function runPauseScript(queue, action) {
  return execFileSync(
    process.execPath,
    [pauseScript, postgresURL, SCHEMA, queue, action],
    { env: process.env, encoding: "utf8" },
  )
}

let freshConnections = 0

function freshOpts(options = {}) {
  freshConnections += 1
  const url = new URL(postgresURL)
  url.searchParams.set("application_name", `hf_fresh_${freshConnections}`)
  return {
    ...options,
    connection: url.toString(),
    schema: SCHEMA,
  }
}

describe("pg-boss", () => {
  let pool

  beforeAll(async () => {
    pool = new Pool({ connectionString: postgresURL, max: 2 })
    try {
      await pool.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`)
      execFileSync(
        process.execPath,
        [setupScript, postgresURL, SCHEMA, "email", "sms"],
        { stdio: "inherit", env: process.env },
      )
    } catch (error) {
      try {
        await pool.end()
      } catch {}
      pool = null
      throw error
    }
  }, 60_000)

  afterAll(async () => {
    if (!pool) return
    try {
      await pool.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`)
    } finally {
      try {
        await pool.end()
      } catch {}
    }
  })

  beforeEach(async () => {
    await pool.query(`DELETE FROM ${SCHEMA}.job`)
  })

  test("libraryLoaded is true when the pg-boss package is imported", () => {
    expect(Plan.ADAPTERS.pg_boss.libraryLoaded()).toBe(true)
    expect(Plan.anyLibraryLoaded()).toBe(true)
  })

  test("empty queues report size 0 and latency 0", async () => {
    const size = await jobQueueSize(sampleOpts)
    expectIntegerCount(size)
    expect(size).toBe(0)
    expect(await jobQueueSize("email", sampleOpts)).toBe(0)
    const latency = await jobQueueLatency(sampleOpts)
    expectLatencyNumber(latency)
    expect(latency).toBe(0)
    expect(await jobQueueLatency("email", sampleOpts)).toBe(0)
  })

  test("live created jobs count toward size and ageable latency", async () => {
    const id = await insertJob(pool, { name: "email" })
    await setTimestamp(pool, id, "start_after", -8)
    const rows = await jobStates(pool)
    expect(rows).toHaveLength(1)
    expect(rows[0].state).toBe("created")
    expect(rows[0].age_from_start_after).toBeGreaterThanOrEqual(5)

    const size = await jobQueueSize("email", sampleOpts)
    expectIntegerCount(size)
    expect(size).toBe(1)
    expect(await jobQueueSize(sampleOpts)).toBe(1)
    const latency = await jobQueueLatency("email", sampleOpts)
    expectLatencyNumber(latency)
    expect(latency).toBeGreaterThanOrEqual(5)
    expect(latency).toBeLessThan(60)
  })

  test("future start_after is excluded until due", async () => {
    const id = await insertJob(pool, {
      name: "email",
      startAfterSeconds: 3600,
    })
    const before = await jobStates(pool)
    expect(before[0].age_from_start_after).toBeLessThan(0)
    expect(await jobQueueSize("email", sampleOpts)).toBe(0)
    expect(await jobQueueLatency("email", sampleOpts)).toBe(0)

    await setTimestamp(pool, id, "start_after", -5)
    const after = await jobStates(pool)
    expect(after[0].age_from_start_after).toBeGreaterThanOrEqual(4)
    expect(await jobQueueSize("email", sampleOpts)).toBe(1)
    const latency = await jobQueueLatency("email", sampleOpts)
    expect(latency).toBeGreaterThanOrEqual(4)
  })

  test("active jobs count toward size by default and never toward latency", async () => {
    const id = await insertJob(pool, { name: "email", state: "active" })
    await setTimestamp(pool, id, "start_after", -300)
    const rows = await jobStates(pool)
    expect(rows[0].state).toBe("active")
    expect(rows[0].age_from_start_after).toBeGreaterThanOrEqual(200)
    const size = await jobQueueSize("email", sampleOpts)
    expectIntegerCount(size)
    expect(size).toBe(1)
    expect(await jobQueueSize(sampleOpts)).toBe(1)
    expect(
      await jobQueueSize("email", { ...sampleOpts, skipWorking: false }),
    ).toBe(1)
    expect(
      await jobQueueSize("email", { ...sampleOpts, skipWorking: null }),
    ).toBe(1)
    expect(await jobQueueLatency("email", sampleOpts)).toBe(0)
  })

  test("an active job past its expiry counts as waiting and not as running", async () => {
    const running = await insertJob(pool, { name: "email", state: "active" })
    await setTimestamp(pool, running, "started_on", -60)
    const orphan = await insertJob(pool, { name: "email", state: "active" })
    await setTimestamp(pool, orphan, "started_on", -3600)
    await setTimestamp(pool, orphan, "start_after", -30)
    const other = await insertJob(pool, { name: "sms", state: "active" })
    await setTimestamp(pool, other, "started_on", -3600)

    expect(await jobQueueWorking("email", sampleOpts)).toBe(1)
    expect(await jobQueueWorking(sampleOpts)).toBe(1)
    expect(await jobQueueSize("email", sampleOpts)).toBe(2)
    expect(await jobQueueSize("email", waitingOpts)).toBe(1)
    expect(await jobQueueSize(waitingOpts)).toBe(2)
    const latency = await jobQueueLatency("email", sampleOpts)
    expect(latency).toBeGreaterThanOrEqual(28)
    expect(latency).toBeLessThan(60)
  })

  test("an active job whose heartbeat stopped counts as waiting where pg-boss keeps one", async () => {
    const has = await hasColumn(pool, "heartbeat_seconds")
    expect(has).toBe(versionAtLeast(installedPgBossVersion(), 12, 0))
    if (!has) return

    const beating = await insertJob(pool, { name: "email", state: "active" })
    const silentA = await insertJob(pool, { name: "email", state: "active" })
    const silentB = await insertJob(pool, { name: "email", state: "active" })
    await setTimestamp(pool, beating, "start_after", -300)
    await setTimestamp(pool, silentA, "start_after", -30)
    await pool.query(
      `UPDATE ${SCHEMA}.job
          SET started_on = now(),
              heartbeat_seconds = 10,
              heartbeat_on = now() - CASE WHEN id = ANY($1::uuid[]) THEN interval '60 seconds' ELSE interval '1 second' END
        WHERE id = ANY($2::uuid[])`,
      [
        [silentA, silentB],
        [beating, silentA, silentB],
      ],
    )

    expect(await jobQueueWorking("email", sampleOpts)).toBe(1)
    expect(await jobQueueSize("email", waitingOpts)).toBe(2)
    expect(await jobQueueSize("email", sampleOpts)).toBe(3)
    const latency = await jobQueueLatency("email", sampleOpts)
    expect(latency).toBeGreaterThanOrEqual(28)
    expect(latency).toBeLessThan(60)
  })

  test("skipWorking leaves active jobs out of size", async () => {
    await insertJob(pool, { name: "email" })
    await insertJob(pool, { name: "email", state: "active" })
    await insertJob(pool, { name: "email", state: "active" })
    expect(await jobQueueSize("email", waitingOpts)).toBe(1)
    expect(await jobQueueSize(waitingOpts)).toBe(1)
    expect(await jobQueueSize("email", sampleOpts)).toBe(3)
  })

  test("a job that pg-boss fetched counts toward size", async () => {
    execFileSync(
      process.execPath,
      [fetchScript, postgresURL, SCHEMA, "email"],
      {
        stdio: "inherit",
        env: process.env,
      },
    )
    const rows = await jobStates(pool)
    expect(rows.map((r) => r.state)).toEqual(["active"])
    expect(await jobQueueWorking("email", sampleOpts)).toBe(1)
    expect(await jobQueueSize("email", sampleOpts)).toBe(1)
    expect(await jobQueueSize("email", waitingOpts)).toBe(0)
  }, 60_000)

  test("an active job in another queue does not count toward a named queue", async () => {
    await insertJob(pool, { name: "email" })
    await insertJob(pool, { name: "sms", state: "active" })
    await insertJob(pool, { name: "sms", state: "active" })

    expect(await jobQueueSize("email", sampleOpts)).toBe(1)
    expect(await jobQueueSize("sms", sampleOpts)).toBe(2)
    expect(await jobQueueSize("email", "sms", sampleOpts)).toBe(3)
    expect(await jobQueueSize(sampleOpts)).toBe(3)
    expect(await jobQueueSize("unknown_queue", sampleOpts)).toBe(0)
  })

  test("terminal states alone are excluded from size and latency", async () => {
    for (const state of ["completed", "cancelled", "failed"]) {
      const id = await insertJob(pool, { name: "email", state })
      await setTimestamp(pool, id, "start_after", -300)
    }
    const rows = await jobStates(pool)
    expect(rows.map((r) => r.state).sort()).toEqual([
      "cancelled",
      "completed",
      "failed",
    ])
    expect(rows.every((r) => r.age_from_start_after >= 200)).toBe(true)

    expect(await jobQueueSize("email", sampleOpts)).toBe(0)
    expect(await jobQueueSize(sampleOpts)).toBe(0)
    expect(await jobQueueLatency("email", sampleOpts)).toBe(0)
    expect(await jobQueueLatency(sampleOpts)).toBe(0)
  })

  test("terminal states mixed with live count only waiting", async () => {
    await insertJob(pool, { name: "email", state: "completed" })
    await insertJob(pool, { name: "email", state: "cancelled" })
    await insertJob(pool, { name: "email", state: "failed" })
    const liveId = await insertJob(pool, { name: "email", state: "created" })
    await setTimestamp(pool, liveId, "start_after", -3)

    expect(await jobQueueSize("email", sampleOpts)).toBe(1)
    expect(await jobQueueLatency("email", sampleOpts)).toBeGreaterThanOrEqual(2)

    const after = await jobStates(pool)
    expect(after.map((r) => r.state).sort()).toEqual([
      "cancelled",
      "completed",
      "created",
      "failed",
    ])
  })

  test("mixed live, due, future, and active jobs count waiting and active", async () => {
    await insertJob(pool, { name: "email" })
    const dueId = await insertJob(pool, { name: "email" })
    await setTimestamp(pool, dueId, "start_after", -10)
    await insertJob(pool, { name: "email", startAfterSeconds: 7200 })
    await insertJob(pool, { name: "email", state: "active" })
    await insertJob(pool, {
      name: "email",
      state: "active",
      startAfterSeconds: 7200,
    })

    const rows = await jobStates(pool)
    expect(rows).toHaveLength(5)
    const future = rows.filter((r) => r.age_from_start_after < 0)
    const active = rows.filter((r) => r.state === "active")
    expect(future).toHaveLength(2)
    expect(active).toHaveLength(2)

    expect(await jobQueueSize("email", sampleOpts)).toBe(4)
    expect(await jobQueueSize(sampleOpts)).toBe(4)
    expect(await jobQueueSize("email", waitingOpts)).toBe(2)
    expect(await jobQueueSize(waitingOpts)).toBe(2)
  })

  test("due retry is included and future retry is excluded", async () => {
    const dueRetry = await insertJob(pool, { name: "email", state: "retry" })
    await setTimestamp(pool, dueRetry, "start_after", -15)
    await insertJob(pool, {
      name: "email",
      state: "retry",
      startAfterSeconds: 600,
    })

    const rows = await jobStates(pool)
    expect(rows.every((r) => r.state === "retry")).toBe(true)
    expect(rows.filter((r) => r.age_from_start_after >= 0)).toHaveLength(1)

    expect(await jobQueueSize("email", sampleOpts)).toBe(1)
    const latency = await jobQueueLatency("email", sampleOpts)
    expect(latency).toBeGreaterThanOrEqual(10)
  })

  test("multi-queue filter and all-queues empty list", async () => {
    await insertJob(pool, { name: "email" })
    await insertJob(pool, { name: "email" })
    await insertJob(pool, { name: "sms" })

    expect(await jobQueueSize("email", sampleOpts)).toBe(2)
    expect(await jobQueueSize("sms", sampleOpts)).toBe(1)
    expect(await jobQueueSize("email", "sms", sampleOpts)).toBe(3)
    expect(await jobQueueSize(sampleOpts)).toBe(3)
    expect(await jobQueueSize("unknown_queue", sampleOpts)).toBe(0)
  })

  test("blank queue names are dropped so empty list measures all queues", async () => {
    await insertJob(pool, { name: "email" })
    await insertJob(pool, { name: "sms" })
    expect(await jobQueueSize("  ", "", null, undefined, sampleOpts)).toBe(2)
    expect(await jobQueueSize("email", "  ", sampleOpts)).toBe(1)
  })

  test("latency uses earliest due start_after not created_on", async () => {
    const older = await insertJob(pool, { name: "email" })
    const newer = await insertJob(pool, { name: "email" })
    await setTimestamp(pool, older, "start_after", -12)
    await setTimestamp(pool, newer, "start_after", -5)
    await setTimestamp(pool, older, "created_on", -7200)
    await setTimestamp(pool, newer, "created_on", -7200)

    const rows = await jobStates(pool)
    const olderRow = rows.find((r) => r.id === older)
    const newerRow = rows.find((r) => r.id === newer)
    expect(olderRow.age_from_created_on).toBeGreaterThan(7000)
    expect(newerRow.age_from_created_on).toBeGreaterThan(7000)
    expect(olderRow.age_from_start_after).toBeGreaterThanOrEqual(8)
    expect(olderRow.age_from_start_after).toBeLessThan(30)

    const latency = await jobQueueLatency("email", sampleOpts)
    expect(latency).toBeGreaterThanOrEqual(8)
    expect(latency).toBeLessThan(30)
  })

  test("multi-queue latency is max age across named queues", async () => {
    const emailOld = await insertJob(pool, { name: "email" })
    const smsNewer = await insertJob(pool, { name: "sms" })
    await setTimestamp(pool, emailOld, "start_after", -50)
    await setTimestamp(pool, smsNewer, "start_after", -12)

    const both = await jobQueueLatency("email", "sms", sampleOpts)
    expect(both).toBeGreaterThanOrEqual(45)
    expect(both).toBeLessThan(90)
    const smsOnly = await jobQueueLatency("sms", sampleOpts)
    expect(smsOnly).toBeGreaterThanOrEqual(10)
    expect(smsOnly).toBeLessThan(30)
    const all = await jobQueueLatency(sampleOpts)
    expect(all).toBeGreaterThanOrEqual(45)
    expect(all).toBeLessThan(90)
  })

  test("blocked jobs are excluded when the column exists", async () => {
    const version = installedPgBossVersion()
    const has = await hasColumn(pool, "blocked")
    if (versionAtLeast(version, 12, 19)) {
      expect(has).toBe(true)
    } else if (!has) {
      const id = await insertJob(pool, { name: "email" })
      await setTimestamp(pool, id, "start_after", -6)
      expect(await jobQueueSize("email", sampleOpts)).toBe(1)
      expect(await jobQueueLatency("email", sampleOpts)).toBeGreaterThanOrEqual(
        4,
      )
      return
    }

    await insertJob(pool, { name: "email", blocked: false })
    await insertJob(pool, { name: "email", blocked: false })
    const blockedId = await insertJob(pool, {
      name: "email",
      blocked: true,
    })
    await setTimestamp(pool, blockedId, "start_after", -30)

    const rows = await jobStates(pool)
    expect(rows.filter((r) => r.blocked === true)).toHaveLength(1)
    expect(rows.filter((r) => r.blocked === false)).toHaveLength(2)

    expect(await jobQueueSize("email", sampleOpts)).toBe(2)
    expect(await jobQueueSize(sampleOpts)).toBe(2)

    const latency = await jobQueueLatency("email", sampleOpts)
    expect(latency).toBeLessThan(20)
  })

  test("blocked-only queue reports size 0 and latency 0 when column exists", async () => {
    const has = await hasColumn(pool, "blocked")
    if (!has) {
      const id = await insertJob(pool, { name: "email" })
      await setTimestamp(pool, id, "start_after", -6)
      expect(await jobQueueSize("email", sampleOpts)).toBe(1)
      expect(await jobQueueLatency("email", sampleOpts)).toBeGreaterThanOrEqual(
        4,
      )
      return
    }

    const id = await insertJob(pool, { name: "email", blocked: true })
    await setTimestamp(pool, id, "start_after", -45)
    const rows = await jobStates(pool)
    expect(rows).toHaveLength(1)
    expect(rows[0].blocked).toBe(true)
    expect(rows[0].age_from_start_after).toBeGreaterThanOrEqual(40)

    expect(await jobQueueSize("email", sampleOpts)).toBe(0)
    expect(await jobQueueSize(sampleOpts)).toBe(0)
    expect(await jobQueueLatency("email", sampleOpts)).toBe(0)
    expect(await jobQueueLatency(sampleOpts)).toBe(0)
  })

  test("connection URL option, borrowed pool, and options.pool", async () => {
    await insertJob(pool, { name: "email" })
    await withEnv(
      {
        HIREFIRE_PG_BOSS_URL: "postgres://127.0.0.1:1/bad",
        DATABASE_URL: "postgres://127.0.0.1:1/bad",
      },
      async () => {
        expect(
          await jobQueueSize("email", {
            connection: postgresURL,
            schema: SCHEMA,
          }),
        ).toBe(1)

        const borrowed = new Pool({ connectionString: postgresURL, max: 1 })
        const query = jest.spyOn(borrowed, "query")
        try {
          expect(
            await jobQueueSize("email", {
              connection: borrowed,
              schema: SCHEMA,
            }),
          ).toBe(1)
          expect(query).toHaveBeenCalled()
          const callsAfterConnection = query.mock.calls.length

          expect(
            await jobQueueSize("email", {
              pool: borrowed,
              schema: SCHEMA,
            }),
          ).toBe(1)
          expect(query.mock.calls.length).toBeGreaterThan(callsAfterConnection)

          const { rows } = await borrowed.query("SELECT 1 AS ok")
          expect(rows[0].ok).toBe(1)
        } finally {
          await borrowed.end()
        }
      },
    )
  })

  test("a dyno asks the server for SSL unless SSL is switched off", async () => {
    await insertJob(pool, { name: "email" })
    await withEnv({ DYNO: "worker.1", PGSSLMODE: undefined }, async () => {
      await expect(jobQueueSize("email", sampleOpts)).rejects.toThrow(
        /does not support SSL/,
      )
      expect(
        await jobQueueSize("email", {
          ...sampleOpts,
          connectionOptions: { ssl: false },
        }),
      ).toBe(1)
    })
    await withEnv({ DYNO: "worker.1", PGSSLMODE: "disable" }, async () => {
      expect(await jobQueueSize("email", sampleOpts)).toBe(1)
    })
  })

  test("invalid schema name is rejected", async () => {
    await expect(
      jobQueueSize("email", { connection: postgresURL, schema: "bad-name!" }),
    ).rejects.toThrow(/Invalid pg-boss schema name/)
    await expect(
      jobQueueLatency({
        connection: postgresURL,
        schema: "1starts_with_digit",
      }),
    ).rejects.toThrow(/Invalid pg-boss schema name/)
  })

  test("sampling never claims jobs or changes state", async () => {
    const id = await insertJob(pool, { name: "email" })
    await setTimestamp(pool, id, "start_after", -7)
    expect(await jobQueueSize("email", sampleOpts)).toBe(1)
    expect(await jobQueueLatency("email", sampleOpts)).toBeGreaterThanOrEqual(5)
    expect(await jobQueueSize("email", sampleOpts)).toBe(1)

    const { rows } = await pool.query(
      `SELECT state::text AS state,
              EXTRACT(EPOCH FROM (now() - start_after))::float8 AS age
         FROM ${SCHEMA}.job WHERE id = $1`,
      [id],
    )
    expect(rows[0].state).toBe("created")
    expect(rows[0].age).toBeGreaterThanOrEqual(5)
  })

  test("jobQueueWorking idle is zero", async () => {
    const working = await jobQueueWorking(sampleOpts)
    expectIntegerCount(working)
    expect(working).toBe(0)
    expect(await jobQueueWorking("email", sampleOpts)).toBe(0)
  })

  test("jobQueueWorking counts active and filters queues", async () => {
    await insertJob(pool, { name: "email", state: "active" })
    await insertJob(pool, { name: "sms", state: "active" })
    await insertJob(pool, { name: "sms", state: "active" })
    await insertJob(pool, { name: "email", state: "created" })

    const working = await jobQueueWorking(sampleOpts)
    expectIntegerCount(working)
    expect(working).toBe(3)
    expect(await jobQueueWorking("email", sampleOpts)).toBe(1)
    expect(await jobQueueWorking("sms", sampleOpts)).toBe(2)
    expect(await jobQueueWorking("critical", sampleOpts)).toBe(0)
    expect(await jobQueueWorking("email", "sms", sampleOpts)).toBe(3)
    expect(await jobQueueSize("email", sampleOpts)).toBe(2)
    expect(await jobQueueSize("sms", sampleOpts)).toBe(2)
  })

  test("plan round samples pg_boss jqs, skip_working, and jql", async () => {
    await insertJob(pool, { name: "email", state: "active" })
    const waiting = await insertJob(pool, { name: "email", state: "created" })
    await setTimestamp(pool, waiting, "start_after", -20)
    const sms = await insertJob(pool, { name: "sms", state: "created" })
    await setTimestamp(pool, sms, "start_after", -20)

    const env = {
      HIREFIRE_PG_BOSS_URL: postgresURL,
      HIREFIRE_PG_BOSS_SCHEMA: SCHEMA,
    }

    const sized = await planSample({
      adapter: "pg_boss",
      queues: ["email", "sms"],
      env,
    })
    expect(Object.values(sized.jqs)[0]).toBe(3)
    expect(sized.wrk).toBeUndefined()

    const skipped = await planSample({
      adapter: "pg_boss",
      queues: ["email"],
      options: { skip_working: true },
      env,
    })
    expect(Object.values(skipped.jqs)[0]).toBe(1)
    expect(Object.values(skipped.wrk)[0]).toBe(1)

    const latency = await planSample({
      adapter: "pg_boss",
      strategy: "jql",
      queues: ["email"],
      env,
    })
    expect(Object.values(latency.jql)[0]).toBeGreaterThanOrEqual(15)
    expect(Object.values(latency.wrk)[0]).toBe(1)
  })

  describe("paused queues", () => {
    let pausable = false

    beforeAll(async () => {
      pausable = await hasColumn(pool, "paused_on", "queue")
    })

    afterEach(async () => {
      if (pausable) {
        await pool.query(`UPDATE ${SCHEMA}.queue SET paused_on = NULL`)
      }
    })

    test("pg-boss 12.40 and later keep the pause in queue.paused_on", () => {
      expect(pausable).toBe(versionAtLeast(installedPgBossVersion(), 12, 40))
    })

    test("a paused queue with waiting jobs reads 0", async () => {
      if (!pausable) return
      const id = await insertJob(pool, { name: "email" })
      await setTimestamp(pool, id, "start_after", -20)
      await insertJob(pool, { name: "email" })
      await setPaused(pool, "email", true)

      expect(await jobQueueSize("email", sampleOpts)).toBe(0)
      expect(await jobQueueSize("email", waitingOpts)).toBe(0)
      expect(await jobQueueSize(sampleOpts)).toBe(0)
      expect(await jobQueueLatency("email", sampleOpts)).toBe(0)
      expect(await jobQueueLatency(sampleOpts)).toBe(0)
    })

    test("each kind of waiting job of a paused queue leaves", async () => {
      if (!pausable) return
      const live = await insertJob(pool, { name: "email" })
      await setTimestamp(pool, live, "start_after", -5)
      const scheduled = await insertJob(pool, {
        name: "email",
        startAfterSeconds: 3600,
      })
      await setTimestamp(pool, scheduled, "start_after", -30)
      const retry = await insertJob(pool, { name: "email", state: "retry" })
      await setTimestamp(pool, retry, "start_after", -10)
      expect(await jobQueueSize("email", sampleOpts)).toBe(3)

      await setPaused(pool, "email", true)
      await insertJob(pool, { name: "email" })

      expect(await jobQueueSize("email", sampleOpts)).toBe(0)
      expect(await jobQueueSize("email", waitingOpts)).toBe(0)
      expect(await jobQueueLatency("email", sampleOpts)).toBe(0)
    })

    test("a running job of a paused queue still counts, and skipWorking leaves it out", async () => {
      if (!pausable) return
      const running = await insertJob(pool, { name: "email", state: "active" })
      await setTimestamp(pool, running, "started_on", -10)
      await insertJob(pool, { name: "email" })
      await setPaused(pool, "email", true)

      expect(await jobQueueSize("email", sampleOpts)).toBe(1)
      expect(await jobQueueWorking("email", sampleOpts)).toBe(1)
      expect(await jobQueueSize("email", waitingOpts)).toBe(0)
      expect(await jobQueueLatency("email", sampleOpts)).toBe(0)
    })

    test("an active job past its expiry leaves with the pause", async () => {
      if (!pausable) return
      const orphan = await insertJob(pool, { name: "email", state: "active" })
      await setTimestamp(pool, orphan, "started_on", -3600)
      await setTimestamp(pool, orphan, "start_after", -30)
      expect(await jobQueueSize("email", sampleOpts)).toBe(1)
      expect(await jobQueueSize("email", waitingOpts)).toBe(1)
      expect(await jobQueueLatency("email", sampleOpts)).toBeGreaterThanOrEqual(
        28,
      )

      await setPaused(pool, "email", true)

      expect(await jobQueueSize("email", sampleOpts)).toBe(0)
      expect(await jobQueueSize("email", waitingOpts)).toBe(0)
      expect(await jobQueueWorking("email", sampleOpts)).toBe(0)
      expect(await jobQueueLatency("email", sampleOpts)).toBe(0)
    })

    test("resuming brings the waiting jobs back", async () => {
      if (!pausable) return
      const id = await insertJob(pool, { name: "email" })
      await setTimestamp(pool, id, "start_after", -20)
      await setPaused(pool, "email", true)
      expect(await jobQueueSize("email", sampleOpts)).toBe(0)

      await setPaused(pool, "email", false)

      expect(await jobQueueSize("email", sampleOpts)).toBe(1)
      expect(await jobQueueLatency("email", sampleOpts)).toBeGreaterThanOrEqual(
        15,
      )
    })

    test("a queue next to a paused one is unaffected", async () => {
      if (!pausable) return
      await insertJob(pool, { name: "email" })
      await insertJob(pool, { name: "email" })
      const sms = await insertJob(pool, { name: "sms" })
      await setTimestamp(pool, sms, "start_after", -20)
      await insertJob(pool, { name: "sms" })
      await insertJob(pool, { name: "sms" })
      await setPaused(pool, "email", true)

      expect(await jobQueueSize("sms", sampleOpts)).toBe(3)
      expect(await jobQueueSize("email", "sms", sampleOpts)).toBe(3)
      expect(await jobQueueLatency("sms", sampleOpts)).toBeGreaterThanOrEqual(
        15,
      )
      expect(
        await jobQueueLatency("email", "sms", sampleOpts),
      ).toBeGreaterThanOrEqual(15)
    })

    test("an empty queue list covers the unpaused waiting jobs and every running one", async () => {
      if (!pausable) return
      await insertJob(pool, { name: "email" })
      await insertJob(pool, { name: "email" })
      await insertJob(pool, { name: "email", state: "active" })
      await insertJob(pool, { name: "sms" })
      await insertJob(pool, { name: "sms" })
      await insertJob(pool, { name: "sms" })
      await insertJob(pool, { name: "sms", state: "active" })
      await setPaused(pool, "email", true)

      expect(await jobQueueSize(sampleOpts)).toBe(5)
      expect(await jobQueueSize(waitingOpts)).toBe(3)
      expect(await jobQueueWorking(sampleOpts)).toBe(2)
    })

    test("pg-boss pauses and resumes what the macro reads", async () => {
      if (!pausable) return
      runPauseScript("email", "send")
      expect(await jobQueueSize("email", sampleOpts)).toBe(1)

      runPauseScript("email", "pause")
      expect(await jobQueueSize("email", sampleOpts)).toBe(0)
      expect(JSON.parse(runPauseScript("email", "fetch"))).toEqual({
        fetched: 0,
      })

      runPauseScript("email", "resume")
      expect(await jobQueueSize("email", sampleOpts)).toBe(1)
      expect(JSON.parse(runPauseScript("email", "fetch"))).toEqual({
        fetched: 1,
      })
      expect(await jobQueueSize("email", waitingOpts)).toBe(0)
    }, 60_000)

    test("plan path records the running jobs of a paused queue", async () => {
      if (!pausable) return
      await insertJob(pool, { name: "email", state: "active" })
      await insertJob(pool, { name: "email" })
      await setPaused(pool, "email", true)

      const env = {
        HIREFIRE_PG_BOSS_URL: postgresURL,
        HIREFIRE_PG_BOSS_SCHEMA: SCHEMA,
      }

      const counted = await planSample({
        adapter: "pg_boss",
        queues: ["email"],
        env,
      })
      expect(Object.values(counted.jqs)[0]).toBe(1)

      const waiting = await planSample({
        adapter: "pg_boss",
        queues: ["email"],
        options: { skip_working: true },
        env,
      })
      expect(Object.values(waiting.jqs)[0]).toBe(0)
      expect(Object.values(waiting.wrk)[0]).toBe(1)
    })
  })

  test("a column of the queue table that the job table lacks is not read as a job column", async () => {
    let missing = null
    for (const name of ["heartbeat_seconds", "blocked"]) {
      if (!(await hasColumn(pool, name))) {
        missing = name
        break
      }
    }
    if (!missing) return

    const added = !(await hasColumn(pool, missing, "queue"))
    if (added) {
      const type = missing === "blocked" ? "boolean" : "integer"
      await pool.query(
        `ALTER TABLE ${SCHEMA}.queue ADD COLUMN ${missing} ${type}`,
      )
    }
    try {
      const id = await insertJob(pool, { name: "email" })
      await setTimestamp(pool, id, "start_after", -10)
      await insertJob(pool, { name: "email", state: "active" })

      expect(await jobQueueSize("email", freshOpts())).toBe(2)
      expect(
        await jobQueueSize("email", freshOpts({ skipWorking: true })),
      ).toBe(1)
      expect(
        await jobQueueLatency("email", freshOpts()),
      ).toBeGreaterThanOrEqual(8)
      expect(await jobQueueWorking("email", freshOpts())).toBe(1)
    } finally {
      if (added) {
        await pool.query(`ALTER TABLE ${SCHEMA}.queue DROP COLUMN ${missing}`)
      }
    }
  })
})
