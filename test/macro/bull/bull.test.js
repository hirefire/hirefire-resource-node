const Queue = require("bull")
const {
  jobQueueLatency,
  jobQueueSize,
  jobQueueWorking,
} = require("../../../dist/macro/bull")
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

const redisURL = `redis://127.0.0.1:${process.env.REDIS_PORT || "6379"}/0`
const altRedisURL = redisURL.replace(/\/0$/, "/1")

describe("Bull", () => {
  let defaultQueue, mailerQueue, redis

  beforeEach(async () => {
    redis = new IORedis(redisURL, {
      maxRetriesPerRequest: 1,
      enableReadyCheck: false,
    })
    await redis.ping()
    await redis.flushdb()
    defaultQueue = new Queue("default", redisURL)
    mailerQueue = new Queue("mailer", redisURL)
    useFakeClock()
  })

  afterEach(async () => {
    jest.useRealTimers()
    try {
      if (defaultQueue) await defaultQueue.close()
    } finally {
      if (mailerQueue) await mailerQueue.close()
    }
    if (redis) {
      redis.disconnect()
      redis = null
    }
  })

  test("libraryLoaded is true when the bull package is imported", () => {
    expect(Plan.ADAPTERS.bull.libraryLoaded()).toBe(true)
    expect(Plan.anyLibraryLoaded()).toBe(true)
  })

  test("jobQueueLatency is unsupported (async reject, not sync throw)", async () => {
    let threwSync = false
    let pending
    try {
      pending = jobQueueLatency("default", { connection: redisURL })
    } catch {
      threwSync = true
    }
    expect(threwSync).toBe(false)
    expect(pending).toBeInstanceOf(Promise)
    await expect(pending).rejects.toThrow(JobQueueLatencyUnsupportedError)
    await expect(jobQueueLatency()).rejects.toThrow(
      "Bull currently does not support job queue latency measurements.",
    )
  })

  test("jobQueueSize without jobs", async () => {
    await redis.set("bull:default:id", "1")
    const size = await jobQueueSize({ connection: redisURL })
    expectIntegerCount(size)
    expect(size).toBe(0)
    expect(await jobQueueSize("default", { connection: redisURL })).toBe(0)
  })

  test("a sample round does not reuse the queue names of another database", async () => {
    await defaultQueue.add({})
    const alt = new IORedis(altRedisURL)
    try {
      await alt.flushdb()
      await alt.rpush("bull:altq:wait", "1", "2")
      await sampleRound.run(new Map(), async () => {
        expect(await jobQueueSize({ connection: redisURL })).toBe(1)
        expect(await jobQueueSize({ connection: altRedisURL })).toBe(2)
      })
    } finally {
      await alt.flushdb()
      await alt.quit()
    }
  })

  test("jobQueueSize with jobs", async () => {
    await defaultQueue.add({})
    await mailerQueue.add({})
    const size = await jobQueueSize({ connection: redisURL })
    expectIntegerCount(size)
    expect(size).toBe(2)
    expect(await jobQueueSize("default", { connection: redisURL })).toBe(1)
    expect(
      await jobQueueSize("default", "mailer", { connection: redisURL }),
    ).toBe(2)
  })

  test("jobQueueSize with jobs scheduled in the past", async () => {
    await redis.set("bull:mailer:id", "1")
    await defaultQueue.add({}, { delay: 15_000 })
    await defaultQueue.add({}, { delay: 30_000 })
    await defaultQueue.add({})
    jest.setSystemTime(Date.now() + 1)
    expect(await redis.llen("bull:default:wait")).toBe(1)
    expect(await redis.zcard("bull:default:delayed")).toBe(2)
    expect(await jobQueueSize({ connection: redisURL })).toBe(1)
    expect(await jobQueueSize("default", { connection: redisURL })).toBe(1)
    expect(await jobQueueSize("mailer", { connection: redisURL })).toBe(0)
    jest.setSystemTime(Date.now() + 15_000)
    expect(await redis.llen("bull:default:wait")).toBe(1)
    expect(await redis.zcard("bull:default:delayed")).toBe(2)
    expect(await jobQueueSize({ connection: redisURL })).toBe(2)
    expect(await jobQueueSize("default", { connection: redisURL })).toBe(2)
    expect(await jobQueueSize("mailer", { connection: redisURL })).toBe(0)
    jest.setSystemTime(Date.now() + 15_000)
    expect(await redis.llen("bull:default:wait")).toBe(1)
    expect(await redis.zcard("bull:default:delayed")).toBe(2)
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
    await defaultQueue.add({})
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
    defaultQueue.process(async () => {
      started()
      await held
    })
    try {
      await defaultQueue.add({})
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
    const worker = new Queue("default", redisURL, {
      settings: { lockDuration: 500, stalledInterval: 0 },
    })
    try {
      worker.process(() => {
        started()
        return new Promise(() => {})
      })
      await defaultQueue.add({})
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

  test("jobQueueSize counts live, due delayed, and active jobs and no future delayed job", async () => {
    await defaultQueue.add({})
    await defaultQueue.add({}, { delay: 1 })
    await defaultQueue.add({}, { delay: 60_000 })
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
    await defaultQueue.add({})
    await running(redis, "default", "a1", "a2")
    await mailerQueue.add({})
    await mailerQueue.add({})
    await mailerQueue.add({})
    await running(redis, "mailer", "m1", "m2", "m3", "m4")
    expect(
      await jobQueueSize("default", "mailer", { connection: redisURL }),
    ).toBe(10)
    expect(
      await jobQueueSize("mailer", "default", { connection: redisURL }),
    ).toBe(10)
    expect(
      await jobQueueSize("default", "mailer", {
        connection: redisURL,
        skipWorking: true,
      }),
    ).toBe(4)
  })

  test("jobQueueSize coerces stringNumbers counts to a number", async () => {
    await defaultQueue.add({})
    const count = await jobQueueSize("default", {
      connection: redisURL,
      connectionOptions: { stringNumbers: true },
    })
    expect(count).toBe(1)
    expect(typeof count).toBe("number")
  })

  test("jobQueueSize counts priority jobs once (not dual-write double-count)", async () => {
    await defaultQueue.add({}, { priority: 1 })
    await defaultQueue.add({}, { priority: 2 })
    await defaultQueue.add({})
    expect(await redis.llen("bull:default:wait")).toBe(3)
    expect(await redis.zcard("bull:default:priority")).toBe(2)
    expect(await jobQueueSize("default", { connection: redisURL })).toBe(3)
    expect(await jobQueueSize({ connection: redisURL })).toBe(3)
  })

  test("a globally paused queue counts none of its waiting jobs", async () => {
    await defaultQueue.add({})
    await defaultQueue.add({}, { priority: 2 })
    await redis.zadd("bull:default:delayed", 4096, "due-1")
    await mailerQueue.add({})
    await defaultQueue.pause()
    await defaultQueue.add({})
    expect(await redis.llen("bull:default:paused")).toBe(3)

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

  test("a globally paused queue still counts its running jobs", async () => {
    await running(redis, "default", "r1")
    await defaultQueue.add({})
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

  test("an all-queues call finds a paused queue by its running jobs alone", async () => {
    await running(redis, "default", "r1")
    await defaultQueue.pause()
    await mailerQueue.add({})

    expect(await jobQueueSize({ connection: redisURL })).toBe(2)
    expect(
      await jobQueueSize({ connection: redisURL, skipWorking: true }),
    ).toBe(1)
    expect(await jobQueueWorking({ connection: redisURL })).toBe(1)
  })

  test("a local pause does not pause the queue", async () => {
    await defaultQueue.pause(true)
    await defaultQueue.add({})
    expect(await jobQueueSize("default", { connection: redisURL })).toBe(1)
  })

  test("plan execute bull jqs on a paused queue records its running jobs alone", async () => {
    await running(redis, "default", "r1")
    await defaultQueue.add({})
    await defaultQueue.pause()

    const counted = await planSample({
      adapter: "bull",
      options: {},
      env: { HIREFIRE_BULL_URL: redisURL },
    })
    expect(Object.values(counted.jqs)[0]).toBe(1)
    expect(counted.wrk).toBeUndefined()

    const waiting = await planSample({
      adapter: "bull",
      options: { skip_working: true },
      env: { HIREFIRE_BULL_URL: redisURL },
    })
    expect(Object.values(waiting.jqs)[0]).toBe(0)
    expect(Object.values(waiting.wrk)[0]).toBe(1)
  })

  test("jobQueueSize does not subtract wait markers (classic Bull has none)", async () => {
    await redis.rpush("bull:default:wait", "0:123")
    expect(await redis.llen("bull:default:wait")).toBe(1)
    expect(await jobQueueSize("default", { connection: redisURL })).toBe(1)
  })

  test("jobQueueSize excludes completed and failed terminal jobs", async () => {
    await defaultQueue.add({})
    await defaultQueue.add({})
    await redis.zadd("bull:default:completed", Date.now(), "job-done-1")
    await redis.zadd("bull:default:failed", Date.now(), "job-fail-1")
    expect(await redis.zcard("bull:default:completed")).toBe(1)
    expect(await redis.zcard("bull:default:failed")).toBe(1)
    expect(await redis.llen("bull:default:wait")).toBe(2)
    expect(await jobQueueSize("default", { connection: redisURL })).toBe(2)
    expect(await jobQueueSize({ connection: redisURL })).toBe(2)
    await redis.del("bull:default:wait")
    expect(await redis.llen("bull:default:wait")).toBe(0)
    expect(await jobQueueSize("default", { connection: redisURL })).toBe(0)
  })

  test("jobQueueSize sums multi-queue wait and due delayed", async () => {
    await defaultQueue.add({})
    await defaultQueue.add({})
    await mailerQueue.add({})
    await mailerQueue.add({}, { delay: 1 })
    jest.setSystemTime(Date.now() + 1)
    expect(await redis.llen("bull:default:wait")).toBe(2)
    expect(await redis.llen("bull:mailer:wait")).toBe(1)
    expect(await redis.zcard("bull:mailer:delayed")).toBe(1)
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
          const count = await jobQueueSize("default", {
            connection: {
              host: url.hostname,
              port: Number(url.port || 6379),
              db: 1,
            },
          })
          expect(count).toBe(1)
        },
      )
    } finally {
      await alt.flushdb()
      await alt.quit()
    }
  })

  test("jobQueueSize uses REDIS_URL ladder and ignores HIREFIRE_BULL_URL", async () => {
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
          HIREFIRE_BULL_URL: "redis://127.0.0.1:1/0",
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

  test("all-queues discovery includes queues that hold only delayed or only paused jobs", async () => {
    await redis.zadd("bull:delayed-only:delayed", 4096, "job-delayed-1")
    expect(await jobQueueSize({ connection: redisURL })).toBe(1)

    await redis.rpush("bull:paused-only:paused", "job-paused-1")
    expect(await jobQueueSize({ connection: redisURL })).toBe(2)
  })

  test("all-queues discovery counts a queue that has only active jobs", async () => {
    await running(redis, "active-only", "job-a1", "job-a2")
    expect(await redis.llen("bull:active-only:active")).toBe(2)
    expect(await jobQueueSize("active-only", { connection: redisURL })).toBe(2)
    expect(await jobQueueSize({ connection: redisURL })).toBe(2)
    expect(
      await jobQueueSize({ connection: redisURL, skipWorking: true }),
    ).toBe(0)
  })

  test("jobQueueSize priority-index-only state does not inflate JQS", async () => {
    await redis.set("bull:prio-only:id", "1")
    await redis.zadd("bull:prio-only:priority", 1, "job-p1")
    expect(await redis.zcard("bull:prio-only:priority")).toBe(1)
    expect(await redis.llen("bull:prio-only:wait")).toBe(0)
    expect(await jobQueueSize("prio-only", { connection: redisURL })).toBe(0)
    expect(await jobQueueSize({ connection: redisURL })).toBe(0)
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
    await defaultQueue.add({})
    await mailerQueue.add({})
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
    await redis.zadd("bull:default:delayed", frozenNow, "job-raw-epoch-score")
    expect(await redis.zcard("bull:default:delayed")).toBe(3)
    expect(await redis.llen("bull:default:wait")).toBe(0)

    expect(await jobQueueSize("default", { connection: redisURL })).toBe(2)

    jest.setSystemTime(frozenNow + 1)
    expect(await jobQueueSize("default", { connection: redisURL })).toBe(3)
  })

  test("jobQueueSize excludes repeatable configs and stalled bookkeeping keys", async () => {
    await defaultQueue.add({})
    await defaultQueue.add({})
    await redis.zadd("bull:default:repeat", Date.now(), "repeat:cron:cfg")
    await redis.sadd("bull:default:stalled", "job-stalled-1")
    await redis.set("bull:default:stalled-check", "1")
    expect(await redis.zcard("bull:default:repeat")).toBe(1)
    expect(await redis.scard("bull:default:stalled")).toBe(1)
    expect(await redis.llen("bull:default:wait")).toBe(2)
    expect(await jobQueueSize("default", { connection: redisURL })).toBe(2)
    expect(await jobQueueSize({ connection: redisURL })).toBe(2)
    await redis.del("bull:default:wait")
    expect(await jobQueueSize("default", { connection: redisURL })).toBe(0)
  })

  test("jobQueueSize counts priority jobs once after a global pause and a resume", async () => {
    await defaultQueue.add({}, { priority: 1 })
    await defaultQueue.add({}, { priority: 5 })
    await defaultQueue.add({})
    await defaultQueue.pause()
    expect(await redis.llen("bull:default:wait")).toBe(0)
    expect(await redis.llen("bull:default:paused")).toBe(3)
    expect(await redis.zcard("bull:default:priority")).toBe(2)
    expect(await jobQueueSize("default", { connection: redisURL })).toBe(0)
    await defaultQueue.resume()
    expect(await jobQueueSize("default", { connection: redisURL })).toBe(3)
  })

  test("jobQueueSize rejects when Redis is unreachable", async () => {
    jest.useRealTimers()
    await expect(
      jobQueueSize({
        connection: "redis://127.0.0.1:1/0",
        connectionOptions: {
          maxRetriesPerRequest: 0,
          connectTimeout: 300,
          commandTimeout: 300,
          retryStrategy: () => null,
          enableOfflineQueue: false,
          lazyConnect: false,
        },
      }),
    ).rejects.toThrow()
  })

  test("a sample of a Redis without a Bull queue fails and says why", async () => {
    await redis.flushdb()
    const why = new RegExp(
      "^No Bull queue is in this Redis\\. HireFire reads Bull queues " +
        'from Redis under the prefix "bull", so it cannot count queues ' +
        "under another prefix or queues that have never had a job or worker\\.$",
    )

    await expect(jobQueueSize({ connection: redisURL })).rejects.toThrow(why)
    await expect(jobQueueWorking({ connection: redisURL })).rejects.toThrow(why)
  })

  test("a sample of queues that are not in this Redis fails and names them", async () => {
    await expect(
      jobQueueSize("critical", { connection: redisURL }),
    ).rejects.toThrow(/^No Bull queue named "critical" is in this Redis\. /)
    await expect(
      jobQueueWorking("critical", "urgent", { connection: redisURL }),
    ).rejects.toThrow(
      /^No Bull queue named "critical", "urgent" is in this Redis\. /,
    )
  })

  test("a sample counts its queues that are in Redis beside one that is not", async () => {
    await defaultQueue.add({})
    await running(redis, "default", "a1")

    expect(
      await jobQueueSize("default", "critical", { connection: redisURL }),
    ).toBe(2)
    expect(
      await jobQueueWorking("critical", "default", { connection: redisURL }),
    ).toBe(1)
  })

  test("all-queues and named samples find a queue by its wait list when id is gone", async () => {
    await defaultQueue.add({})
    await redis.del("bull:default:id")

    expect(await jobQueueSize({ connection: redisURL })).toBe(1)
    expect(await jobQueueSize("default", { connection: redisURL })).toBe(1)
  })

  test("an idle queue whose completed jobs were removed still reads zero", async () => {
    jest.useRealTimers()
    let finished
    const done = new Promise((resolve) => {
      finished = resolve
    })
    defaultQueue.process(async () => "ok")
    defaultQueue.on("completed", finished)
    await defaultQueue.add({}, { removeOnComplete: true })
    await done
    await defaultQueue.close()
    defaultQueue = null
    await redis.del("bull:default:stalled-check")

    expect(await jobQueueSize("default", { connection: redisURL })).toBe(0)
    expect(await jobQueueSize({ connection: redisURL })).toBe(0)
    expect(await jobQueueWorking("default", { connection: redisURL })).toBe(0)
    expect(await jobQueueWorking({ connection: redisURL })).toBe(0)
  })

  test("an idle queue with a running worker and no prior jobs reads zero", async () => {
    jest.useRealTimers()
    defaultQueue.process(async () => "ok")
    await until(() => redis.exists("bull:default:stalled-check"), {
      timeout: 2000,
    })

    expect(await jobQueueSize("default", { connection: redisURL })).toBe(0)
    expect(await jobQueueSize({ connection: redisURL })).toBe(0)
    expect(await jobQueueWorking("default", { connection: redisURL })).toBe(0)
    expect(await jobQueueWorking({ connection: redisURL })).toBe(0)
  })

  test("an empty paused queue reads zero", async () => {
    await defaultQueue.pause()

    expect(await jobQueueSize("default", { connection: redisURL })).toBe(0)
    expect(await jobQueueSize({ connection: redisURL })).toBe(0)
    expect(await jobQueueWorking("default", { connection: redisURL })).toBe(0)
    expect(await jobQueueWorking({ connection: redisURL })).toBe(0)
  })

  test("jobQueueWorking idle is zero", async () => {
    await redis.set("bull:default:id", "1")
    const working = await jobQueueWorking({ connection: redisURL })
    expectIntegerCount(working)
    expect(working).toBe(0)
    expect(await jobQueueWorking("default", { connection: redisURL })).toBe(0)
  })

  test("jobQueueWorking counts active and filters queues", async () => {
    await running(redis, "default", "a1")
    await running(redis, "mailer", "m1", "m2")
    await defaultQueue.add({})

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

  test("plan round samples bull jqs and honors skip_working", async () => {
    await running(redis, "default", "a1", "a2")
    await defaultQueue.add({})

    const counted = await planSample({
      adapter: "bull",
      env: { HIREFIRE_BULL_URL: redisURL },
    })
    expect(Object.values(counted.jqs)[0]).toBe(3)
    expect(counted.wrk).toBeUndefined()

    const waiting = await planSample({
      adapter: "bull",
      options: { skip_working: true },
      env: { HIREFIRE_BULL_URL: redisURL },
    })
    expect(Object.values(waiting.jqs)[0]).toBe(1)
    expect(Object.values(waiting.wrk)[0]).toBe(2)
  })

  test("custom prefix reads queues under that prefix via option and HIREFIRE_BULL_PREFIX", async () => {
    const customQueue = new Queue("jobs", redisURL, { prefix: "myapp" })
    try {
      await defaultQueue.add({})
      await customQueue.add({})
      await redis.lpush("myapp:jobs:active", "r1")
      await redis.set("myapp:jobs:r1:lock", "1")

      expect(
        await jobQueueSize("jobs", { connection: redisURL, prefix: "myapp" }),
      ).toBe(2)
      expect(
        await jobQueueSize("jobs", {
          connection: redisURL,
          prefix: "myapp",
          skipWorking: true,
        }),
      ).toBe(1)
      expect(
        await jobQueueSize({ connection: redisURL, prefix: "myapp" }),
      ).toBe(2)
      expect(
        await jobQueueWorking({ connection: redisURL, prefix: "myapp" }),
      ).toBe(1)

      await withEnv({ HIREFIRE_BULL_PREFIX: "myapp" }, async () => {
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
        adapter: "bull",
        queues: ["jobs"],
        options: { skip_working: true },
        env: {
          HIREFIRE_BULL_URL: redisURL,
          HIREFIRE_BULL_PREFIX: "myapp",
        },
      })
      expect(Object.values(planned.jqs)[0]).toBe(1)
      expect(Object.values(planned.wrk)[0]).toBe(1)

      await expect(
        jobQueueSize("missing", { connection: redisURL, prefix: "myapp" }),
      ).rejects.toThrow(
        /^No Bull queue named "missing" is in this Redis\. HireFire reads Bull queues from Redis under the prefix "myapp",/,
      )
    } finally {
      await customQueue.close()
    }
  })
})
