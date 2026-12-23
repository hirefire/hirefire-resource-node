const { Queue, Worker } = require("bullmq")
const {
  jobQueueLatency,
  jobQueueSize,
  jobQueueWorking,
} = require("../../../dist/macro/bullmq")
const { JobQueueLatencyUnsupportedError } = require("../../../dist/errors")
const { Plan } = require("../../../dist/plan")
const { sampleRound } = require("../../../dist/sample_round")
const IORedis = require("ioredis")
const { until, withEnv } = require("../../support")
const {
  expectIntegerCount,
  planSample,
  running,
  useFakeClock,
} = require("../helpers")

const redisPort = Number(process.env.REDIS_PORT || "6379")
const redisURL = `redis://127.0.0.1:${redisPort}/0`
const altRedisURL = redisURL.replace(/\/0$/, "/1")

function queueConnection() {
  return {
    host: "127.0.0.1",
    port: redisPort,
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
  }
}

describe("BullMQ", () => {
  let defaultQueue, mailerQueue, redis

  beforeEach(async () => {
    redis = new IORedis(redisURL, {
      maxRetriesPerRequest: 1,
      enableReadyCheck: false,
    })
    await redis.ping()
    await redis.flushdb()
    defaultQueue = new Queue("default", { connection: queueConnection() })
    mailerQueue = new Queue("mailer", { connection: queueConnection() })
    for (const queue of ["default", "mailer"]) {
      await until(() => redis.exists(`bull:${queue}:meta`), { timeout: 2000 })
    }
    useFakeClock()
  })

  afterEach(async () => {
    jest.useRealTimers()
    for (const queue of [defaultQueue, mailerQueue]) {
      if (!queue) continue
      await queue.close()
      if (typeof queue.disconnect === "function") {
        await queue.disconnect()
      }
    }
    if (redis) {
      redis.disconnect()
      redis = null
    }
  })

  test("libraryLoaded is true when the bullmq package is imported", () => {
    expect(Plan.ADAPTERS.bullmq.libraryLoaded()).toBe(true)
    expect(Plan.anyLibraryLoaded()).toBe(true)
  })

  test("jobQueueLatency is unsupported", async () => {
    await expect(jobQueueLatency()).rejects.toThrow(
      JobQueueLatencyUnsupportedError,
    )
    await expect(jobQueueLatency()).rejects.toThrow(
      "BullMQ currently does not support job queue latency measurements.",
    )
  })

  test("jobQueueSize without jobs", async () => {
    const size = await jobQueueSize({ connection: redisURL })
    expectIntegerCount(size)
    expect(size).toBe(0)
    expect(await jobQueueSize("default", { connection: redisURL })).toBe(0)
  })

  test("jobQueueSize with jobs", async () => {
    await defaultQueue.add("testJob", {})
    await mailerQueue.add("testJob", {})
    const size = await jobQueueSize({ connection: redisURL })
    expectIntegerCount(size)
    expect(size).toBe(2)
    expect(await jobQueueSize("default", { connection: redisURL })).toBe(1)
    expect(
      await jobQueueSize("default", "mailer", { connection: redisURL }),
    ).toBe(2)
  })

  test("a paused queue counts none of its waiting jobs", async () => {
    await defaultQueue.add("liveJob", {})
    await defaultQueue.add("prioJob", {}, { priority: 1 })
    await redis.zadd("bull:default:delayed", 4096, "due-1")
    await mailerQueue.add("liveJob", {})
    await defaultQueue.pause()
    await defaultQueue.add("addedWhilePaused", {})

    expect(await jobQueueSize("default", { connection: redisURL })).toBe(0)
    expect(
      await jobQueueSize("default", {
        connection: redisURL,
        skipWorking: true,
      }),
    ).toBe(0)
    expect(await jobQueueSize("mailer", { connection: redisURL })).toBe(1)
    expect(
      await jobQueueSize("default", "mailer", { connection: redisURL }),
    ).toBe(1)
    expect(await jobQueueSize({ connection: redisURL })).toBe(1)

    await defaultQueue.resume()
    expect(await jobQueueSize("default", { connection: redisURL })).toBe(4)
  })

  test("a paused queue still counts its running jobs", async () => {
    await running(redis, "default", "r1")
    await defaultQueue.add("liveJob", {})
    await defaultQueue.pause()

    expect(await jobQueueSize("default", { connection: redisURL })).toBe(1)
    expect(await jobQueueWorking("default", { connection: redisURL })).toBe(1)
    expect(
      await jobQueueSize("default", {
        connection: redisURL,
        skipWorking: true,
      }),
    ).toBe(0)
  })

  test("the job of a worker that is gone leaves with the pause", async () => {
    await redis.lpush("bull:default:active", "orphan")
    await defaultQueue.pause()

    expect(await jobQueueSize("default", { connection: redisURL })).toBe(0)
    expect(await jobQueueWorking("default", { connection: redisURL })).toBe(0)
  })

  test("a paused queue with a marker and a running job reads only the running job", async () => {
    await running(redis, "default", "r1")
    await defaultQueue.add("liveJob", {})
    await defaultQueue.pause()
    await redis.rpush("bull:default:paused", "0:0")
    await redis.rpush("bull:default:wait", "0:0")

    expect(await jobQueueSize("default", { connection: redisURL })).toBe(1)
  })

  test("an unpaused queue subtracts a BullMQ 4 wait marker and does not affect another queue", async () => {
    await redis.rpush("bull:default:wait", "0:0")
    await mailerQueue.add("liveJob", {})

    expect(await jobQueueSize("default", { connection: redisURL })).toBe(0)
    expect(
      await jobQueueSize("default", "mailer", { connection: redisURL }),
    ).toBe(1)

    await defaultQueue.add("liveJob", {})
    await redis.del("bull:default:wait")
    await redis.rpush("bull:default:wait", "job-1", "0:0")

    expect(await jobQueueSize("default", { connection: redisURL })).toBe(1)
    expect(
      await jobQueueSize("default", "mailer", { connection: redisURL }),
    ).toBe(2)
  })

  test("a paused worker does not pause the queue", async () => {
    const worker = new Worker("default", async () => {}, {
      connection: queueConnection(),
      autorun: false,
    })
    try {
      await worker.pause(true)
      await defaultQueue.add("liveJob", {})
      expect(await jobQueueSize("default", { connection: redisURL })).toBe(1)
    } finally {
      await worker.close(true)
    }
  })

  test("plan execute bullmq jqs on a paused queue records its running jobs alone", async () => {
    await running(redis, "default", "r1")
    await defaultQueue.add("liveJob", {})
    await defaultQueue.pause()

    const counted = await planSample({
      adapter: "bullmq",
      options: {},
      env: { HIREFIRE_BULLMQ_URL: redisURL },
    })
    expect(Object.values(counted.jqs)[0]).toBe(1)
    expect(counted.wrk).toBeUndefined()

    const waiting = await planSample({
      adapter: "bullmq",
      options: { skip_working: true },
      env: { HIREFIRE_BULLMQ_URL: redisURL },
    })
    expect(Object.values(waiting.jqs)[0]).toBe(0)
    expect(Object.values(waiting.wrk)[0]).toBe(1)
  })

  test("jobQueueSize counts prioritized jobs once", async () => {
    await defaultQueue.add("prioJob", {}, { priority: 1 })
    expect(await jobQueueSize("default", { connection: redisURL })).toBe(1)
  })

  test("jobQueueSize uses REDIS_URL ladder and ignores HIREFIRE_BULLMQ_URL", async () => {
    const alt = new IORedis(altRedisURL)
    try {
      await alt.flushdb()
      await alt.rpush("bull:default:wait", "1")
      await withEnv(
        {
          REDIS_TLS_URL: undefined,
          REDIS_URL: altRedisURL,
          REDISTOGO_URL: undefined,
          REDISCLOUD_URL: undefined,
          OPENREDIS_URL: undefined,
          HIREFIRE_BULLMQ_URL: "redis://127.0.0.1:1/0",
        },
        async () => {
          expect(await jobQueueSize("default")).toBe(1)
        },
      )
    } finally {
      await alt.flushdb()
      await alt.quit()
    }
  })

  test("jobQueueSize with jobs scheduled in the past", async () => {
    await defaultQueue.add("pastScheduledJob", {}, { delay: 15_000 })
    await defaultQueue.add("pastScheduledJob", {}, { delay: 30_000 })
    await defaultQueue.add("pastScheduledJob")
    jest.setSystemTime(Date.now() + 1)
    expect(await jobQueueSize({ connection: redisURL })).toBe(1)
    expect(await jobQueueSize("default", { connection: redisURL })).toBe(1)
    expect(await jobQueueSize("mailer", { connection: redisURL })).toBe(0)
    jest.setSystemTime(Date.now() + 15_000)
    expect(await jobQueueSize({ connection: redisURL })).toBe(2)
    expect(await jobQueueSize("default", { connection: redisURL })).toBe(2)
    expect(await jobQueueSize("mailer", { connection: redisURL })).toBe(0)
    jest.setSystemTime(Date.now() + 15_000)
    expect(await jobQueueSize({ connection: redisURL })).toBe(3)
    expect(await jobQueueSize("default", { connection: redisURL })).toBe(3)
    expect(await jobQueueSize("mailer", { connection: redisURL })).toBe(0)
  })

  test("jobQueueSize counts active jobs by default", async () => {
    await running(redis, "default", "job-active-1", "job-active-2")
    expect(await redis.llen("bull:default:active")).toBe(2)
    const size = await jobQueueSize("default", { connection: redisURL })
    expectIntegerCount(size)
    expect(size).toBe(2)
    expect(await jobQueueSize({ connection: redisURL })).toBe(2)
    expect(
      await jobQueueSize("default", {
        connection: redisURL,
        skipWorking: false,
      }),
    ).toBe(2)
    expect(
      await jobQueueSize("default", {
        connection: redisURL,
        skipWorking: null,
      }),
    ).toBe(2)
  })

  test("jobQueueSize with skipWorking leaves active jobs out", async () => {
    await defaultQueue.add("liveJob", {})
    await running(redis, "default", "job-active-1", "job-active-2")
    expect(
      await jobQueueSize("default", {
        connection: redisURL,
        skipWorking: true,
      }),
    ).toBe(1)
    expect(
      await jobQueueSize({ connection: redisURL, skipWorking: true }),
    ).toBe(1)
  })

  test("jobQueueSize counts a job that a worker is processing", async () => {
    jest.useRealTimers()
    let release
    const held = new Promise((resolve) => {
      release = resolve
    })
    let started
    const processing = new Promise((resolve) => {
      started = resolve
    })
    const worker = new Worker(
      "default",
      async () => {
        started()
        await held
      },
      { connection: queueConnection() },
    )
    try {
      await defaultQueue.add("heldJob", {})
      await processing
      expect(await jobQueueWorking("default", { connection: redisURL })).toBe(1)
      expect(await jobQueueSize("default", { connection: redisURL })).toBe(1)
      expect(
        await jobQueueSize("default", {
          connection: redisURL,
          skipWorking: true,
        }),
      ).toBe(0)
    } finally {
      release()
      await worker.close()
    }
  })

  test("an active job without its lock counts as waiting and not as running", async () => {
    await running(redis, "default", "held")
    await redis.lpush("bull:default:active", "orphan-1", "orphan-2")
    await running(redis, "mailer", "held-1", "held-2")
    await redis.lpush("bull:mailer:active", "orphan-3")

    expect(await jobQueueWorking("default", { connection: redisURL })).toBe(1)
    expect(await jobQueueWorking({ connection: redisURL })).toBe(3)
    expect(await jobQueueSize("default", { connection: redisURL })).toBe(3)
    expect(
      await jobQueueSize("default", {
        connection: redisURL,
        skipWorking: true,
      }),
    ).toBe(2)
    expect(
      await jobQueueSize({ connection: redisURL, skipWorking: true }),
    ).toBe(3)
  })

  test("the job of a worker that is gone counts as waiting once its lock expired", async () => {
    jest.useRealTimers()
    let started
    const processing = new Promise((resolve) => {
      started = resolve
    })
    const worker = new Worker(
      "default",
      () => {
        started()
        return new Promise(() => {})
      },
      {
        connection: queueConnection(),
        lockDuration: 500,
        stalledInterval: 600_000,
      },
    )
    try {
      await defaultQueue.add("orphan", {})
      await processing
    } finally {
      await worker.close(true)
    }
    const [id] = await redis.lrange("bull:default:active", 0, -1)
    await until(async () => !(await redis.exists(`bull:default:${id}:lock`)), {
      interval: 50,
    })

    expect(await jobQueueWorking("default", { connection: redisURL })).toBe(0)
    expect(await jobQueueSize("default", { connection: redisURL })).toBe(1)
    expect(
      await jobQueueSize("default", {
        connection: redisURL,
        skipWorking: true,
      }),
    ).toBe(1)
  })

  test("all-queues discovery includes queues that hold only delayed jobs", async () => {
    await redis.zadd("bull:delayed-only:delayed", 4096, "job-delayed-1")
    expect(await jobQueueSize({ connection: redisURL })).toBe(1)
  })

  test("a paused list without the pause flag is not counted, since no worker reads it", async () => {
    await redis.rpush("bull:default:paused", "left-1", "left-2", "0:0")
    await defaultQueue.add("liveJob", {})

    expect(await jobQueueSize("default", { connection: redisURL })).toBe(1)
    expect(await jobQueueSize({ connection: redisURL })).toBe(1)
  })

  test("an all-queues call finds a paused queue by its running jobs alone", async () => {
    await running(redis, "default", "r1")
    await defaultQueue.pause()
    await mailerQueue.add("liveJob", {})

    expect(await jobQueueSize({ connection: redisURL })).toBe(2)
    expect(
      await jobQueueSize({ connection: redisURL, skipWorking: true }),
    ).toBe(1)
    expect(await jobQueueWorking({ connection: redisURL })).toBe(1)
  })

  test("all-queues discovery includes active-only and prioritized-only queues", async () => {
    await running(redis, "active-only", "job-active-1")
    await redis.zadd("bull:prioritized-only:prioritized", 1, "job-priority-1")

    expect(await jobQueueWorking({ connection: redisURL })).toBe(1)
    expect(await jobQueueSize({ connection: redisURL })).toBe(2)
    expect(
      await jobQueueSize({ connection: redisURL, skipWorking: true }),
    ).toBe(1)
  })

  test("a database with 5,000 job hashes is walked in pages of 1,000 keys", async () => {
    async function scans() {
      const stats = await redis.info("commandstats")
      const match = stats.match(/cmdstat_scan:calls=(\d+)/)
      return match ? Number(match[1]) : 0
    }
    await redis.lpush("bull:default:wait", "1", "2", "3")
    for (let offset = 0; offset < 5000; offset += 1000) {
      const pipeline = redis.pipeline()
      for (let index = offset; index < offset + 1000; index += 1) {
        pipeline.hset(`bull:default:${index}`, "name", "job")
      }
      await pipeline.exec()
    }
    const before = await scans()

    expect(await jobQueueSize({ connection: redisURL })).toBe(3)

    const calls = (await scans()) - before
    expect(calls).toBeGreaterThanOrEqual(5)
    expect(calls).toBeLessThanOrEqual(10)
  })

  test("jobQueueSize counts live, due delayed, and active jobs and no future delayed job", async () => {
    await defaultQueue.add("liveJob", {})
    await defaultQueue.add("dueDelayedJob", {}, { delay: 1 })
    await defaultQueue.add("futureDelayedJob", {}, { delay: 60_000 })
    await running(redis, "default", "job-active-1", "job-active-2")
    jest.setSystemTime(Date.now() + 1)
    expect(await jobQueueSize({ connection: redisURL })).toBe(4)
    expect(await jobQueueSize("default", { connection: redisURL })).toBe(4)
    expect(
      await jobQueueSize("default", {
        connection: redisURL,
        skipWorking: true,
      }),
    ).toBe(2)
    expect(await redis.llen("bull:default:active")).toBe(2)
  })

  test("jobQueueSize sums active jobs across two queues in one call", async () => {
    await defaultQueue.add("liveJob", {})
    await running(redis, "default", "a1", "a2")
    await mailerQueue.add("liveJob", {})
    await mailerQueue.add("liveJob", {})
    await mailerQueue.add("liveJob", {})
    await mailerQueue.add("prioJob", {}, { priority: 1 })
    await running(redis, "mailer", "m1", "m2", "m3", "m4")
    expect(
      await jobQueueSize("default", "mailer", { connection: redisURL }),
    ).toBe(11)
    expect(
      await jobQueueSize("mailer", "default", { connection: redisURL }),
    ).toBe(11)
    expect(
      await jobQueueSize("default", "mailer", {
        connection: redisURL,
        skipWorking: true,
      }),
    ).toBe(5)
  })

  test("jobQueueSize coerces stringNumbers counts to a number", async () => {
    await defaultQueue.add("testJob", {})
    const count = await jobQueueSize("default", {
      connection: redisURL,
      connectionOptions: { stringNumbers: true },
    })
    expect(count).toBe(1)
    expect(typeof count).toBe("number")
  })

  test("jobQueueSize excludes completed and failed terminal jobs", async () => {
    await defaultQueue.add("liveJob", {})
    await defaultQueue.add("liveJob", {})
    await redis.zadd("bull:default:completed", Date.now(), "job-done-1")
    await redis.zadd("bull:default:failed", Date.now(), "job-fail-1")
    expect(await redis.zcard("bull:default:completed")).toBe(1)
    expect(await redis.zcard("bull:default:failed")).toBe(1)
    expect(await jobQueueSize("default", { connection: redisURL })).toBe(2)
    expect(await jobQueueSize({ connection: redisURL })).toBe(2)
    await redis.del("bull:default:wait")
    expect(await jobQueueSize("default", { connection: redisURL })).toBe(0)
  })

  test("jobQueueSize sums multi-queue wait and due delayed", async () => {
    await defaultQueue.add("liveJob", {})
    await defaultQueue.add("liveJob", {})
    await mailerQueue.add("liveJob", {})
    await mailerQueue.add("dueDelayedJob", {}, { delay: 1 })
    jest.setSystemTime(Date.now() + 1)
    expect(
      await jobQueueSize("default", "mailer", { connection: redisURL }),
    ).toBe(4)
    expect(await jobQueueSize({ connection: redisURL })).toBe(4)
    expect(await jobQueueSize("default", { connection: redisURL })).toBe(2)
    expect(await jobQueueSize("mailer", { connection: redisURL })).toBe(2)
  })

  test("jobQueueSize accepts object-form connection options", async () => {
    const alt = new IORedis(altRedisURL)
    try {
      await alt.flushdb()
      await alt.rpush("bull:default:wait", "1")
      const url = new URL(redisURL)
      await withEnv(
        {
          REDIS_TLS_URL: undefined,
          REDIS_URL: "redis://127.0.0.1:1/0",
          REDISTOGO_URL: undefined,
          REDISCLOUD_URL: undefined,
          OPENREDIS_URL: undefined,
        },
        async () => {
          for (const connection of [
            { host: url.hostname, port: Number(url.port || 6379), db: 1 },
            { url: altRedisURL, maxRetriesPerRequest: null },
          ]) {
            expect(await jobQueueSize("default", { connection })).toBe(1)
          }
        },
      )
    } finally {
      await alt.flushdb()
      await alt.quit()
    }
  })

  test("jobQueueSize reads the Redis of an ioredis client that is passed as the connection", async () => {
    const app = new IORedis(altRedisURL, {
      maxRetriesPerRequest: null,
      enableOfflineQueue: false,
    })
    expect(app.options.db).toBe(1)
    try {
      await until(() => app.status === "ready")
      await app.flushdb()
      await app.lpush("bull:default:wait", "1", "2", "3")

      await withEnv(
        {
          REDIS_TLS_URL: undefined,
          REDIS_URL: "redis://127.0.0.1:1/0",
          REDISTOGO_URL: undefined,
          REDISCLOUD_URL: undefined,
          OPENREDIS_URL: undefined,
        },
        async () => {
          expect(await jobQueueSize("default", { connection: app })).toBe(3)
          expect(await jobQueueSize({ connection: app })).toBe(3)
        },
      )
      expect(app.status).toBe("ready")
    } finally {
      if (app.status === "ready") await app.flushdb()
      app.disconnect()
    }
  })

  test("jobQueueSize drops blank and whitespace-only queue names", async () => {
    await defaultQueue.add("liveJob", {})
    await mailerQueue.add("liveJob", {})
    expect(
      await jobQueueSize("default", "  ", "", null, undefined, {
        connection: redisURL,
      }),
    ).toBe(1)
    expect(await jobQueueSize("  ", "", { connection: redisURL })).toBe(2)
  })

  test("jobQueueSize uses delayed score upper bound (due vs not-due boundary)", async () => {
    const frozenNow = 1_700_000_000_000
    const delayedUpper = (frozenNow + 1) * 0x1000 - 1
    jest.setSystemTime(frozenNow)

    await redis.zadd("bull:default:delayed", delayedUpper, "job-due-edge")
    await redis.zadd(
      "bull:default:delayed",
      delayedUpper + 1,
      "job-future-edge",
    )
    await redis.zadd(
      "bull:default:delayed",
      frozenNow * 0x1000,
      "job-packed-due",
    )
    await redis.zadd(
      "bull:default:delayed",
      (frozenNow + 60_000) * 0x1000,
      "job-packed-future",
    )
    expect(await redis.zcard("bull:default:delayed")).toBe(4)
    expect(await jobQueueSize("default", { connection: redisURL })).toBe(2)
  })

  test("jobQueueSize excludes repeatable configs and stalled bookkeeping keys", async () => {
    await defaultQueue.add("liveJob", {})
    await defaultQueue.add("liveJob", {})
    await redis.zadd("bull:default:repeat", Date.now(), "repeat:cron:cfg")
    await redis.sadd("bull:default:stalled", "job-stalled-1")
    await redis.set("bull:default:stalled-check", "1")
    expect(await redis.zcard("bull:default:repeat")).toBe(1)
    expect(await redis.scard("bull:default:stalled")).toBe(1)
    expect(await jobQueueSize("default", { connection: redisURL })).toBe(2)
    expect(await jobQueueSize({ connection: redisURL })).toBe(2)
    await redis.del("bull:default:wait")
    expect(await jobQueueSize("default", { connection: redisURL })).toBe(0)
  })

  test("a sample round does not reuse the queue names of another database", async () => {
    await defaultQueue.add("liveJob", {})
    const alt = new IORedis(altRedisURL)
    try {
      await alt.flushdb()
      await alt.rpush("bull:altq:wait", "1", "2")
      await alt.hset("bull:altq:meta", "opts.maxLenEvents", "10000")
      await sampleRound.run(new Map(), async () => {
        expect(await jobQueueSize({ connection: redisURL })).toBe(1)
        expect(await jobQueueSize({ connection: altRedisURL })).toBe(2)
      })
    } finally {
      await alt.flushdb()
      await alt.quit()
    }
  })

  test("jobQueueSize counts priority jobs once after a pause and a resume", async () => {
    await defaultQueue.add("prioJob", {}, { priority: 1 })
    await defaultQueue.add("prioJob", {}, { priority: 5 })
    await defaultQueue.add("plainJob", {})
    await defaultQueue.pause()
    expect(await jobQueueSize("default", { connection: redisURL })).toBe(0)
    await defaultQueue.resume()
    expect(await jobQueueSize("default", { connection: redisURL })).toBe(3)
  })

  test("jobQueueSize rejects when Redis is unreachable", async () => {
    jest.useRealTimers()
    await expect(
      jobQueueSize({ connection: "redis://127.0.0.1:1/0" }),
    ).rejects.toThrow()
  })

  test("a sample of a Redis without a BullMQ queue fails and says why", async () => {
    await redis.flushdb()
    const why = new RegExp(
      "^No BullMQ queue is in this Redis\\. HireFire reads BullMQ queues " +
        'from Redis under the prefix "bull", so it cannot count the queues ' +
        "of BullMQ's PostgreSQL backend or those of another prefix\\.$",
    )

    await expect(jobQueueSize({ connection: redisURL })).rejects.toThrow(why)
    await expect(jobQueueWorking({ connection: redisURL })).rejects.toThrow(why)
  })

  test("a sample of queues that are not in this Redis fails and names them", async () => {
    await expect(
      jobQueueSize("critical", { connection: redisURL }),
    ).rejects.toThrow(/^No BullMQ queue named "critical" is in this Redis\. /)
    await expect(
      jobQueueWorking("critical", "urgent", { connection: redisURL }),
    ).rejects.toThrow(
      /^No BullMQ queue named "critical", "urgent" is in this Redis\. /,
    )
  })

  test("a sample counts its queues that are in Redis beside one that is not", async () => {
    await defaultQueue.add("liveJob", {})
    await running(redis, "default", "a1")

    expect(
      await jobQueueSize("default", "critical", { connection: redisURL }),
    ).toBe(2)
    expect(
      await jobQueueWorking("critical", "default", { connection: redisURL }),
    ).toBe(1)
  })

  test("all-queues and named samples find a queue by its wait list when all meta hashes are gone", async () => {
    await defaultQueue.add("liveJob", {})
    await redis.del("bull:default:meta", "bull:mailer:meta")

    expect(await jobQueueSize({ connection: redisURL })).toBe(1)
    expect(await jobQueueSize("default", { connection: redisURL })).toBe(1)
  })

  test("an all-queues sample finds a queue that BullMQ created and that holds no job", async () => {
    await redis.flushdb()
    await redis.hset("bull:idle:meta", "opts.maxLenEvents", "10000")

    expect(await jobQueueSize({ connection: redisURL })).toBe(0)
    expect(await jobQueueWorking({ connection: redisURL })).toBe(0)
  })

  test("jobQueueWorking idle is zero", async () => {
    const working = await jobQueueWorking({ connection: redisURL })
    expectIntegerCount(working)
    expect(working).toBe(0)
    expect(await jobQueueWorking("default", { connection: redisURL })).toBe(0)
  })

  test("jobQueueWorking counts active and filters queues", async () => {
    await running(redis, "default", "a1")
    await running(redis, "mailer", "m1", "m2")
    await defaultQueue.add("liveJob", {})

    const working = await jobQueueWorking({ connection: redisURL })
    expectIntegerCount(working)
    expect(working).toBe(3)
    expect(await jobQueueWorking("default", { connection: redisURL })).toBe(1)
    expect(await jobQueueWorking("mailer", { connection: redisURL })).toBe(2)
    expect(
      await jobQueueWorking("default", "mailer", { connection: redisURL }),
    ).toBe(3)
    expect(await jobQueueSize("default", { connection: redisURL })).toBe(2)
    expect(await jobQueueSize("mailer", { connection: redisURL })).toBe(2)
  })

  test("plan round samples bullmq jqs and honors skip_working", async () => {
    await running(redis, "default", "a1", "a2")
    await defaultQueue.add("liveJob", {})

    const counted = await planSample({
      adapter: "bullmq",
      env: { HIREFIRE_BULLMQ_URL: redisURL },
    })
    expect(Object.values(counted.jqs)[0]).toBe(3)
    expect(counted.wrk).toBeUndefined()

    const waiting = await planSample({
      adapter: "bullmq",
      options: { skip_working: true },
      env: { HIREFIRE_BULLMQ_URL: redisURL },
    })
    expect(Object.values(waiting.jqs)[0]).toBe(1)
    expect(Object.values(waiting.wrk)[0]).toBe(2)
  })

  test("custom prefix reads queues under that prefix via option and HIREFIRE_BULLMQ_PREFIX", async () => {
    const customQueue = new Queue("jobs", {
      connection: queueConnection(),
      prefix: "{myapp}",
    })
    try {
      await until(() => redis.exists("{myapp}:jobs:meta"), { timeout: 2000 })
      await defaultQueue.add("defaultJob", {})
      await customQueue.add("customJob", {})
      await redis.lpush("{myapp}:jobs:active", "r1")
      await redis.set("{myapp}:jobs:r1:lock", "1")

      expect(
        await jobQueueSize("jobs", { connection: redisURL, prefix: "{myapp}" }),
      ).toBe(2)
      expect(
        await jobQueueSize("jobs", {
          connection: redisURL,
          prefix: "{myapp}",
          skipWorking: true,
        }),
      ).toBe(1)
      expect(
        await jobQueueSize({ connection: redisURL, prefix: "{myapp}" }),
      ).toBe(2)
      expect(
        await jobQueueWorking({ connection: redisURL, prefix: "{myapp}" }),
      ).toBe(1)

      await withEnv({ HIREFIRE_BULLMQ_PREFIX: "{myapp}" }, async () => {
        expect(await jobQueueSize("jobs", { connection: redisURL })).toBe(2)
        expect(await jobQueueWorking("jobs", { connection: redisURL })).toBe(1)
        expect(
          await jobQueueSize("default", {
            connection: redisURL,
            prefix: "bull",
          }),
        ).toBe(1)
      })

      const planned = await planSample({
        adapter: "bullmq",
        queues: ["jobs"],
        options: { skip_working: true },
        env: {
          HIREFIRE_BULLMQ_URL: redisURL,
          HIREFIRE_BULLMQ_PREFIX: "{myapp}",
        },
      })
      expect(Object.values(planned.jqs)[0]).toBe(1)
      expect(Object.values(planned.wrk)[0]).toBe(1)

      await expect(
        jobQueueSize("missing", { connection: redisURL, prefix: "{myapp}" }),
      ).rejects.toThrow(
        /^No BullMQ queue named "missing" is in this Redis\. HireFire reads BullMQ queues from Redis under the prefix "\{myapp\}",/,
      )
    } finally {
      await customQueue.close()
      if (typeof customQueue.disconnect === "function") {
        await customQueue.disconnect()
      }
    }
  })
})
