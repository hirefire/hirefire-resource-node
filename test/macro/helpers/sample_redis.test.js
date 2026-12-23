jest.mock("ioredis", () => jest.fn())

const util = require("util")
const IORedis = require("ioredis")
const { withEnv } = require("../../support")
const { sample, activity } = require("../../../dist/macro/helpers/sample_redis")
const { sampleRound } = require("../../../dist/sample_round")
const { SampleIncompleteError } = require("../../../dist/errors")

const URL = "redis://127.0.0.1:6379/0"
const SECURE_URL = "rediss://127.0.0.1:6379/0"
const LADDER = [
  "DYNO",
  "REDIS_TLS_URL",
  "REDIS_URL",
  "REDISTOGO_URL",
  "REDISCLOUD_URL",
  "OPENREDIS_URL",
]
const CLEAR_LADDER = Object.fromEntries(LADDER.map((name) => [name, undefined]))

describe("the Redis sample helper", () => {
  let clients
  let replies
  let pages

  function waiting(args, states = ["wait"]) {
    return sample(
      args,
      states,
      (pipeline, key) => pipeline.llen(`${key}wait`),
      ([wait]) => Number(wait),
    )
  }

  function client(options = {}) {
    const commands = []
    const made = {
      commands,
      options: { host: "127.0.0.1", port: 6379, db: 0, ...options },
      on: jest.fn(),
      quit: jest.fn().mockResolvedValue("OK"),
      disconnect: jest.fn(),
      scan: jest.fn(async () => pages.shift() ?? ["0", []]),
      pipeline: () => ({
        llen(key) {
          commands.push(["llen", key])
        },
        zcard(key) {
          commands.push(["zcard", key])
        },
        exec: jest.fn(async () => {
          if (replies instanceof Error) throw replies
          return replies ?? commands.map(() => [null, 0])
        }),
      }),
    }
    clients.push(made)
    return made
  }

  beforeEach(() => {
    clients = []
    replies = null
    pages = []
    IORedis.mockImplementation((first) =>
      client(typeof first === "object" ? first : {}),
    )
  })

  afterEach(() => {
    jest.resetAllMocks()
  })

  test("a URL opens a client with the limits of a sample", async () => {
    await waiting(["default", { connection: URL }])

    expect(IORedis).toHaveBeenCalledTimes(1)
    const [url, options] = IORedis.mock.calls[0]
    expect(url).toBe(URL)
    expect(options).toEqual({
      maxRetriesPerRequest: 1,
      connectTimeout: 5000,
      commandTimeout: 5000,
      enableOfflineQueue: true,
      retryStrategy: expect.any(Function),
    })
    expect([1, 2, 3, 4].map(options.retryStrategy)).toEqual([
      50,
      100,
      null,
      null,
    ])
  })

  test("connection options of the caller win over the limits of a sample", async () => {
    await waiting([
      "default",
      {
        connection: URL,
        connectionOptions: { connectTimeout: 1234, maxRetriesPerRequest: 3 },
      },
    ])

    expect(IORedis.mock.calls[0][1]).toMatchObject({
      connectTimeout: 1234,
      maxRetriesPerRequest: 3,
      commandTimeout: 5000,
    })
  })

  test("an options object opens a client from it, under the connection options and over the limits", async () => {
    await waiting([
      "default",
      {
        connection: {
          host: "10.0.0.5",
          port: 6380,
          db: 1,
          connectTimeout: 100,
        },
        connectionOptions: { db: 3 },
      },
    ])

    expect(IORedis.mock.calls[0]).toEqual([
      {
        maxRetriesPerRequest: 1,
        connectTimeout: 100,
        commandTimeout: 5000,
        enableOfflineQueue: true,
        retryStrategy: expect.any(Function),
        host: "10.0.0.5",
        port: 6380,
        db: 3,
      },
    ])
  })

  test("a URL in an options object opens a client for it, with the rest as its options", async () => {
    await waiting([
      "default",
      {
        connection: { url: URL, keyPrefix: "app:", connectTimeout: 100 },
        connectionOptions: { keyPrefix: "" },
      },
    ])

    expect(IORedis.mock.calls[0]).toEqual([
      URL,
      {
        maxRetriesPerRequest: 1,
        connectTimeout: 100,
        commandTimeout: 5000,
        enableOfflineQueue: true,
        retryStrategy: expect.any(Function),
        keyPrefix: "",
      },
    ])
  })

  test("an options object whose URL is undefined opens a client from the rest", async () => {
    await waiting([
      "default",
      { connection: { url: undefined, host: "10.0.0.5" } },
    ])

    const [options, ...rest] = IORedis.mock.calls[0]
    expect(rest).toEqual([])
    expect(options).toMatchObject({ host: "10.0.0.5", connectTimeout: 5000 })
    expect(options).not.toHaveProperty("url")
  })

  test("a client of the app is duplicated with the limits of a sample, and is not closed", async () => {
    const copies = []
    const app = {
      options: { host: "10.0.0.5", port: 6380, enableOfflineQueue: false },
      quit: jest.fn(),
      disconnect: jest.fn(),
      duplicate: jest.fn((overrides) => {
        copies.push(client({ ...app.options, ...overrides }))
        return copies.at(-1)
      }),
    }
    process.env.DYNO = "worker.1"
    replies = [[null, 6]]

    const total = await waiting([
      "default",
      { connection: app, connectionOptions: { db: 3 } },
    ])

    expect(total).toBe(6)
    expect(IORedis).not.toHaveBeenCalled()
    expect(app.duplicate.mock.calls).toEqual([
      [
        {
          maxRetriesPerRequest: 1,
          connectTimeout: 5000,
          commandTimeout: 5000,
          enableOfflineQueue: true,
          retryStrategy: expect.any(Function),
          db: 3,
        },
      ],
    ])
    expect(copies[0].quit).toHaveBeenCalledTimes(1)
    expect(app.quit).not.toHaveBeenCalled()
    expect(app.disconnect).not.toHaveBeenCalled()
  })

  test("without a connection the first variable of the ladder that is set is used", async () => {
    await withEnv(CLEAR_LADDER, async () => {
      await waiting(["default"])
      expect(IORedis.mock.calls[0][0]).toBe("redis://localhost:6379/0")

      for (const name of LADDER.slice(1).reverse()) {
        process.env[name] = `redis://${name.toLowerCase()}:6379/0`
        await waiting(["default"])
        expect(IORedis.mock.calls.at(-1)[0]).toBe(process.env[name])
      }

      await waiting(["default", { connection: URL }])
      expect(IORedis.mock.calls.at(-1)[0]).toBe(URL)
    })
  })

  test("a variable of the ladder that is blank counts as not set", async () => {
    await withEnv(
      {
        ...CLEAR_LADDER,
        REDIS_TLS_URL: " ",
        REDIS_URL: "",
        REDISTOGO_URL: " redis://togo:6379/0 ",
      },
      async () => {
        await waiting(["default"])

        expect(IORedis.mock.calls.at(-1)[0]).toBe("redis://togo:6379/0")

        process.env.REDISTOGO_URL = "\t"
        await waiting(["default"])

        expect(IORedis.mock.calls.at(-1)[0]).toBe("redis://localhost:6379/0")
      },
    )
  })

  describe("on a dyno", () => {
    beforeEach(() => {
      process.env.DYNO = "worker.1"
    })

    test("a rediss URL connects without certificate verification", async () => {
      await waiting(["default", { connection: SECURE_URL }])
      await withEnv(
        { ...CLEAR_LADDER, DYNO: "worker.1", REDIS_URL: SECURE_URL },
        () => waiting(["default"]),
      )

      await waiting(["default", { connection: { url: SECURE_URL } }])

      for (const [url, options] of IORedis.mock.calls) {
        expect(url).toBe(SECURE_URL)
        expect(options.tls).toEqual({ rejectUnauthorized: false })
      }
      expect(IORedis).toHaveBeenCalledTimes(3)
    })

    test("the TLS options beside a URL in an options object are used as given", async () => {
      const tls = { ca: "certificate" }
      await waiting(["default", { connection: { url: SECURE_URL, tls } }])

      expect(IORedis.mock.calls[0][1].tls).toBe(tls)
    })

    test.each([[{}], [{ rejectUnauthorized: true }], [{ ca: "certificate" }]])(
      "connectionOptions.tls %j is used as given",
      async (tls) => {
        await waiting([
          "default",
          { connection: SECURE_URL, connectionOptions: { tls } },
        ])

        expect(IORedis.mock.calls[0][1].tls).toBe(tls)
      },
    )

    test("a redis URL and an options object get no TLS option", async () => {
      await waiting(["default", { connection: URL }])
      await waiting(["default", { connection: "REDISS://127.0.0.1:6379/0" }])
      await waiting(["default", { connection: { host: "127.0.0.1" } }])

      expect(IORedis.mock.calls[0][1]).not.toHaveProperty("tls")
      expect(IORedis.mock.calls[1][1]).not.toHaveProperty("tls")
      expect(IORedis.mock.calls[2][0]).not.toHaveProperty("tls")
    })
  })

  test("off a dyno a rediss URL gets no TLS option", async () => {
    await waiting(["default", { connection: SECURE_URL }])
    process.env.DYNO = ""
    await waiting(["default", { connection: SECURE_URL }])
    process.env.DYNO = " \t"
    await waiting(["default", { connection: SECURE_URL }])

    expect(IORedis.mock.calls[0][1]).not.toHaveProperty("tls")
    expect(IORedis.mock.calls[1][1]).not.toHaveProperty("tls")
    expect(IORedis.mock.calls[2][1]).not.toHaveProperty("tls")
  })

  test("the first error event of the client is added without mutating the caught error", async () => {
    const original = Object.freeze(
      new Error("Reached the max retries per request limit"),
    )
    IORedis.mockImplementation(() => {
      const made = client()
      made.pipeline = () => ({
        llen() {},
        exec: async () => {
          const listener = made.on.mock.calls.find(
            ([event]) => event === "error",
          )?.[1]
          listener(new Error("self-signed certificate"))
          listener(new Error("second error"))
          throw original
        },
      })
      return made
    })

    const caught = await waiting(["default", { connection: URL }]).catch(
      (error) => error,
    )
    expect(caught).toBeInstanceOf(Error)
    expect(caught).not.toBe(original)
    expect(util.types.isNativeError(caught)).toBe(true)
    if (typeof Error.isError === "function") {
      expect(Error.isError(caught)).toBe(true)
    }
    expect(typeof caught.stack).toBe("string")
    expect(caught.stack).toBe(original.stack)
    expect(caught.message).toBe(
      "Reached the max retries per request limit (self-signed certificate)",
    )
    expect(original.message).toBe("Reached the max retries per request limit")
    expect(clients[0].on).toHaveBeenCalledWith("error", expect.any(Function))
  })

  test("adding an error event keeps the native Error brand, stack, subclass, and own properties", async () => {
    const tag = Symbol("tag")
    const cause = new Error("root cause")
    const custom = Object.assign(new Error("command failed", { cause }), {
      code: "ECONNRESET",
      [tag]: "redis",
    })
    Object.defineProperty(custom, "hidden", {
      value: "secret",
      enumerable: false,
    })
    Object.freeze(custom)

    const incomplete = new SampleIncompleteError("walk too slow")
    const inner = [new Error("first"), new Error("second")]
    const aggregate = new AggregateError(inner, "all attempts failed")
    const stackless = new Error("without stack")
    delete stackless.stack

    async function failWith(thrown, eventError = new Error("EPIPE")) {
      IORedis.mockImplementationOnce(() => {
        const made = client()
        made.pipeline = () => ({
          llen() {},
          exec: async () => {
            const listener = made.on.mock.calls.find(
              ([event]) => event === "error",
            )?.[1]
            listener(eventError)
            throw thrown
          },
        })
        return made
      })
      return waiting(["default", { connection: URL }]).catch((error) => error)
    }

    const wrappedCustom = await failWith(custom)
    expect(wrappedCustom).toBeInstanceOf(Error)
    expect(wrappedCustom).not.toBe(custom)
    expect(util.types.isNativeError(wrappedCustom)).toBe(true)
    if (typeof Error.isError === "function") {
      expect(Error.isError(wrappedCustom)).toBe(true)
    }
    expect(wrappedCustom.message).toBe("command failed (EPIPE)")
    expect(typeof wrappedCustom.stack).toBe("string")
    expect(wrappedCustom.stack).toBe(custom.stack)
    expect(wrappedCustom.cause).toBe(cause)
    expect(wrappedCustom.code).toBe("ECONNRESET")
    expect(wrappedCustom[tag]).toBe("redis")
    expect(wrappedCustom.hidden).toBe("secret")
    expect(
      Object.getOwnPropertyDescriptor(wrappedCustom, "hidden").enumerable,
    ).toBe(false)
    expect(custom.message).toBe("command failed")

    const wrappedIncomplete = await failWith(incomplete)
    expect(wrappedIncomplete).toBeInstanceOf(SampleIncompleteError)
    expect(wrappedIncomplete).toBeInstanceOf(Error)
    expect(util.types.isNativeError(wrappedIncomplete)).toBe(true)
    expect(wrappedIncomplete.name).toBe("SampleIncompleteError")
    expect(wrappedIncomplete.message).toBe("walk too slow (EPIPE)")
    expect(typeof wrappedIncomplete.stack).toBe("string")
    expect(wrappedIncomplete.stack).toBe(incomplete.stack)
    expect(incomplete.message).toBe("walk too slow")

    const wrappedAggregate = await failWith(aggregate)
    expect(wrappedAggregate).toBeInstanceOf(AggregateError)
    expect(wrappedAggregate).toBeInstanceOf(Error)
    expect(util.types.isNativeError(wrappedAggregate)).toBe(true)
    expect(wrappedAggregate.name).toBe("AggregateError")
    expect(wrappedAggregate.errors).toEqual(inner)
    expect(wrappedAggregate.message).toBe("all attempts failed (EPIPE)")
    expect(typeof wrappedAggregate.stack).toBe("string")
    expect(wrappedAggregate.stack).toBe(aggregate.stack)
    expect(aggregate.message).toBe("all attempts failed")

    const wrappedStackless = await failWith(stackless)
    expect(wrappedStackless).toBeInstanceOf(Error)
    expect(util.types.isNativeError(wrappedStackless)).toBe(true)
    expect(wrappedStackless.message).toBe("without stack (EPIPE)")
    expect(typeof wrappedStackless.stack).toBe("string")
  })

  test("a non-Error rejection is rethrown as is even when an error event fired", async () => {
    IORedis.mockImplementationOnce(() => {
      const made = client()
      made.pipeline = () => ({
        llen() {},
        exec: async () => {
          const listener = made.on.mock.calls.find(
            ([event]) => event === "error",
          )?.[1]
          listener(new Error("connect ECONNREFUSED"))
          throw "plain failure"
        },
      })
      return made
    })

    await expect(waiting(["default", { connection: URL }])).rejects.toBe(
      "plain failure",
    )
  })

  test.each([
    [
      "the text of its first inner error",
      [
        new Error("connect ECONNREFUSED ::1:6379"),
        new Error("connect ECONNREFUSED 127.0.0.1:6379"),
      ],
      /^Reached the max retries per request limit \(connect ECONNREFUSED ::1:6379\)$/,
    ],
    [
      "nothing when it holds no error",
      [],
      /^Reached the max retries per request limit$/,
    ],
  ])(
    "an error event without a text of its own adds %s to the error of a failed sample",
    async (_, errors, message) => {
      IORedis.mockImplementation(() => {
        const made = client()
        made.pipeline = () => ({
          llen() {},
          exec: async () => {
            const listener = made.on.mock.calls.find(
              ([event]) => event === "error",
            )?.[1]
            listener(new AggregateError(errors, ""))
            throw new Error("Reached the max retries per request limit")
          },
        })
        return made
      })

      await expect(waiting(["default", { connection: URL }])).rejects.toThrow(
        message,
      )
      expect(clients[0].on).toHaveBeenCalledWith("error", expect.any(Function))
    },
  )

  test("an error that is itself the error event is left as it is, and so is a failure without an error event", async () => {
    const refused = new Error("connect ECONNREFUSED")
    IORedis.mockImplementationOnce(() => {
      const made = client()
      made.pipeline = () => ({
        llen() {},
        exec: async () => {
          const listener = made.on.mock.calls.find(
            ([event]) => event === "error",
          )?.[1]
          listener(refused)
          throw refused
        },
      })
      return made
    })

    await expect(waiting(["default", { connection: URL }])).rejects.toThrow(
      /^connect ECONNREFUSED$/,
    )
    expect(clients[0].on).toHaveBeenCalledWith("error", expect.any(Function))

    replies = new Error("pipeline failed")
    await expect(waiting(["default", { connection: URL }])).rejects.toThrow(
      /^pipeline failed$/,
    )
  })

  test("queue names are trimmed and counted once, and the replies of each queue are counted apart", async () => {
    replies = [
      [null, 2],
      [null, "3"],
    ]
    const seen = []

    const total = await sample(
      [" default ", "default", ["mailer", null, "  "], { connection: URL }],
      ["wait"],
      (pipeline, key) => pipeline.llen(`${key}wait`),
      (queue) => {
        seen.push(queue)
        return Number(queue[0])
      },
    )

    expect(total).toBe(5)
    expect(seen).toEqual([[2], ["3"]])
    expect(clients[0].commands).toEqual([
      ["llen", "bull:default:wait"],
      ["llen", "bull:mailer:wait"],
    ])
    expect(clients[0].scan).not.toHaveBeenCalled()
  })

  test("every reply of a queue reaches its count, in the order of the commands", async () => {
    replies = [
      [null, 1],
      [null, 2],
      [null, 3],
      [null, 4],
    ]
    const seen = []

    await sample(
      ["a", "b", { connection: URL }],
      ["wait"],
      (pipeline, key) => {
        pipeline.llen(`${key}wait`)
        pipeline.zcard(`${key}delayed`)
      },
      (queue) => seen.push(queue),
    )

    expect(seen).toEqual([
      [1, 2],
      [3, 4],
    ])
    expect(clients[0].commands).toEqual([
      ["llen", "bull:a:wait"],
      ["zcard", "bull:a:delayed"],
      ["llen", "bull:b:wait"],
      ["zcard", "bull:b:delayed"],
    ])
  })

  test("activity asks with one script for the active jobs of a queue and how many of them hold their lock", () => {
    const pipeline = { eval: jest.fn() }

    activity(pipeline, "bull:default:")

    expect(pipeline.eval.mock.calls).toEqual([
      [expect.any(String), 1, "bull:default:active", "bull:default:"],
    ])
    const script = pipeline.eval.mock.calls[0][0]
    expect(script).toContain('redis.call("LRANGE", KEYS[1], 0, -1)')
    expect(script).toContain('redis.call("EXISTS", ARGV[1] .. id .. ":lock")')
    expect(script).toContain("return {#active, running}")
  })

  test("a queue count below zero is clamped per queue and cannot subtract from another queue", async () => {
    const counts = [-1, 5]
    const total = await sample(
      ["first", "second", { connection: URL }],
      ["wait"],
      (pipeline, key) => pipeline.llen(`${key}wait`),
      () => counts.shift(),
    )

    expect(total).toBe(5)

    const single = await sample(
      ["default", { connection: URL }],
      ["wait"],
      (pipeline, key) => pipeline.llen(`${key}wait`),
      () => -1,
    )

    expect(single).toBe(0)
  })

  test("the error of one command fails the sample, and the client is closed", async () => {
    replies = [
      [null, 1],
      [new Error("WRONGTYPE"), null],
    ]

    await expect(waiting(["a", "b", { connection: URL }])).rejects.toThrow(
      "WRONGTYPE",
    )
    expect(clients[0].quit).toHaveBeenCalledTimes(1)
  })

  test("the client is closed after a sample, after a failed pipeline, and after a failed walk", async () => {
    await waiting(["default", { connection: URL }])
    expect(clients[0].quit).toHaveBeenCalledTimes(1)
    expect(clients[0].disconnect).not.toHaveBeenCalled()

    replies = new Error("pipeline failed")
    await expect(waiting(["default", { connection: URL }])).rejects.toThrow(
      "pipeline failed",
    )
    expect(clients[1].quit).toHaveBeenCalledTimes(1)

    replies = null
    IORedis.mockImplementationOnce(() => {
      const made = client()
      made.scan.mockRejectedValue(new Error("walk failed"))
      return made
    })
    await expect(waiting([{ connection: URL }])).rejects.toThrow("walk failed")
    expect(clients[2].quit).toHaveBeenCalledTimes(1)
  })

  test("a client that cannot quit is disconnected, and the outcome of the sample stands", async () => {
    IORedis.mockImplementation(() => {
      const made = client()
      made.quit.mockRejectedValue(new Error("quit failed"))
      return made
    })
    replies = [[null, 4]]

    await expect(waiting(["default", { connection: URL }])).resolves.toBe(4)
    expect(clients[0].disconnect).toHaveBeenCalledTimes(1)

    replies = new Error("pipeline failed")
    await expect(waiting(["default", { connection: URL }])).rejects.toThrow(
      "pipeline failed",
    )
    expect(clients[1].disconnect).toHaveBeenCalledTimes(1)
  })

  test("without queue names the keys are walked page by page for the queues in one of the states", async () => {
    pages = [
      ["7", ["bull:default:wait", "bull:default:active", "bull:other:meta"]],
      ["12", []],
      ["0", ["bull:mailer:active", "bull:a:b:wait", "bull:old:completed"]],
    ]

    await waiting([{ connection: URL }], ["wait", "active"])

    expect(clients[0].scan.mock.calls).toEqual([
      ["0", "MATCH", "bull:*", "COUNT", 1000],
      ["7", "MATCH", "bull:*", "COUNT", 1000],
      ["12", "MATCH", "bull:*", "COUNT", 1000],
    ])
    expect(clients[0].commands).toEqual([
      ["llen", "bull:default:wait"],
      ["llen", "bull:mailer:wait"],
      ["llen", "bull:a:b:wait"],
    ])
  })

  test("a key counts only when the whole key has the form of a queue state", async () => {
    pages = [
      [
        "0",
        [
          "xbull:a:wait",
          "bull:b:waiting",
          "bull:c:wait:extra",
          "bull::wait",
          "bull:d:wait",
        ],
      ],
    ]

    await waiting([{ connection: URL }], ["wait"])

    expect(clients[0].commands).toEqual([
      ["llen", "bull::wait"],
      ["llen", "bull:d:wait"],
    ])
  })

  describe("a walk of many keys", () => {
    function slow(milliseconds) {
      IORedis.mockImplementationOnce(() => {
        const made = client()
        made.scan.mockImplementation(async () => {
          jest.advanceTimersByTime(milliseconds)
          return pages.shift()
        })
        return made
      })
    }

    beforeEach(() => {
      jest.useFakeTimers()
      pages = [
        ["5", ["bull:a:wait"]],
        ["9", ["bull:b:wait"]],
        ["0", ["bull:c:wait"]],
      ]
    })

    afterEach(() => {
      jest.useRealTimers()
    })

    test("is given up after 2 seconds, with an error that asks for queue names", async () => {
      slow(1001)

      const error = await waiting([{ connection: URL }]).catch((error) => error)

      expect(error).toBeInstanceOf(SampleIncompleteError)
      expect(error.message).toBe(
        "Listing the queues took more than 2 seconds, because the Redis " +
          "database holds many keys. Name the queues of this sample, so " +
          "that the keys are not walked.",
      )
      expect(clients[0].scan).toHaveBeenCalledTimes(2)
      expect(clients[0].commands).toEqual([])
      expect(clients[0].quit).toHaveBeenCalledTimes(1)
    })

    test("goes on at exactly 2 seconds", async () => {
      slow(1000)

      await expect(waiting([{ connection: URL }])).resolves.toBe(0)
      expect(clients[0].scan).toHaveBeenCalledTimes(3)
      expect(clients[0].commands).toHaveLength(3)
    })

    test("keeps a last page that arrives late", async () => {
      pages = [["0", ["bull:a:wait"]]]
      slow(60_000)

      await expect(waiting([{ connection: URL }])).resolves.toBe(0)
      expect(clients[0].commands).toEqual([["llen", "bull:a:wait"]])
    })

    test("measures each walk from its own start", async () => {
      slow(1500)
      pages = [["0", []]]
      await waiting([{ connection: URL }])

      slow(1500)
      pages = [
        ["5", []],
        ["0", []],
      ]
      await expect(waiting([{ connection: URL }])).resolves.toBe(0)
    })
  })

  test("a walk without queues skips the pipeline and gives zero", async () => {
    IORedis.mockImplementationOnce(() => {
      const made = client()
      made.pipeline = jest.fn(() => {
        throw new Error("pipeline should not run")
      })
      return made
    })

    await expect(waiting([{ connection: URL }])).resolves.toBe(0)
    expect(clients[0].pipeline).not.toHaveBeenCalled()
  })

  test("a whitespace-only connection string falls back to environment URLs", async () => {
    await withEnv(
      { ...CLEAR_LADDER, REDIS_URL: "redis://env-redis:6379/1" },
      async () => {
        await expect(waiting(["default", { connection: "   " }])).resolves.toBe(
          0,
        )
        expect(IORedis).toHaveBeenCalledWith(
          "redis://env-redis:6379/1",
          expect.any(Object),
        )
      },
    )
  })

  describe("in a sample round", () => {
    function round(body) {
      return sampleRound.run(new Map(), body)
    }

    test("the queues of one Redis are walked once", async () => {
      pages = [["0", ["bull:default:wait"]]]

      await round(async () => {
        await waiting([{ connection: URL }])
        await waiting([{ connection: URL }])
      })

      expect(clients[0].scan).toHaveBeenCalledTimes(1)
      expect(clients[1].scan).not.toHaveBeenCalled()
      expect(clients[1].commands).toEqual([["llen", "bull:default:wait"]])
    })

    test.each([
      ["host", { host: "10.0.0.5" }],
      ["port", { port: 6380 }],
      ["database", { db: 1 }],
      ["socket", { path: "/tmp/redis.sock" }],
    ])("another %s is walked apart", async (_part, other) => {
      await round(async () => {
        await waiting([{ connection: {} }])
        await waiting([{ connection: other }])
      })

      expect(clients[0].scan).toHaveBeenCalledTimes(1)
      expect(clients[1].scan).toHaveBeenCalledTimes(1)
    })

    test("different sentinel groups or sentinel lists are walked apart", async () => {
      const sentinelsA = [{ host: "s1", port: 26379 }]
      const sentinelsB = [{ host: "s2", port: 26379 }]

      await round(async () => {
        await waiting([{ connection: { sentinels: sentinelsA, name: "a" } }])
        await waiting([{ connection: { sentinels: sentinelsA, name: "b" } }])
        await waiting([{ connection: { sentinels: sentinelsB, name: "a" } }])
      })

      expect(clients[0].scan).toHaveBeenCalledTimes(1)
      expect(clients[1].scan).toHaveBeenCalledTimes(1)
      expect(clients[2].scan).toHaveBeenCalledTimes(1)
    })

    test("the same sentinel group shares a walk regardless of entry or key order", async () => {
      pages = [["0", ["bull:default:wait"]]]

      await round(async () => {
        await waiting([
          {
            connection: {
              sentinels: [
                { host: "s1", port: 26379 },
                { host: "s2", port: 26379 },
              ],
              name: "a",
            },
          },
        ])
        await waiting([
          {
            connection: {
              sentinels: [
                { port: 26379, host: "s2" },
                { port: 26379, host: "s1" },
              ],
              name: "a",
            },
          },
        ])
      })

      expect(clients[0].scan).toHaveBeenCalledTimes(1)
      expect(clients[1].scan).not.toHaveBeenCalled()
      expect(clients[1].commands).toEqual([["llen", "bull:default:wait"]])
    })

    test("other states are walked apart", async () => {
      await round(async () => {
        await waiting([{ connection: URL }], ["wait", "priority"])
        await waiting([{ connection: URL }], ["wait", "prioritized"])
      })

      expect(clients[0].scan).toHaveBeenCalledTimes(1)
      expect(clients[1].scan).toHaveBeenCalledTimes(1)
    })

    test("another prefix is walked apart", async () => {
      pages = [
        ["0", ["bull:a:wait"]],
        ["0", ["myapp:b:wait"]],
      ]

      await round(async () => {
        await waiting([{ connection: URL }])
        await waiting([{ connection: URL, prefix: "myapp" }])
      })

      expect(clients[0].scan.mock.calls).toEqual([
        ["0", "MATCH", "bull:*", "COUNT", 1000],
      ])
      expect(clients[1].scan.mock.calls).toEqual([
        ["0", "MATCH", "myapp:*", "COUNT", 1000],
      ])
      expect(clients[0].commands).toEqual([["llen", "bull:a:wait"]])
      expect(clients[1].commands).toEqual([["llen", "myapp:b:wait"]])
    })

    test("a transient failed walk is evicted so later samples in the round retry", async () => {
      IORedis.mockImplementationOnce(() => {
        const made = client()
        made.scan.mockRejectedValue(new Error("walk failed"))
        return made
      })
      pages = [["0", ["bull:default:wait"]]]
      replies = [[null, 3]]

      await round(async () => {
        await expect(waiting([{ connection: URL }])).rejects.toThrow(
          "walk failed",
        )
        await expect(waiting([{ connection: URL }])).resolves.toBe(3)
        await expect(waiting(["default", { connection: URL }])).resolves.toBe(3)
      })
      expect(clients[0].scan).toHaveBeenCalledTimes(1)
      expect(clients[1].scan).toHaveBeenCalledTimes(1)
    })

    test("an incomplete walk stays cached for the round without double-appending connection errors", async () => {
      const incomplete = new SampleIncompleteError("walk too slow")
      IORedis.mockImplementationOnce(() => {
        const made = client()
        made.scan.mockImplementation(async () => {
          const listener = made.on.mock.calls.find(
            ([event]) => event === "error",
          )?.[1]
          listener(new Error("ECONNRESET"))
          throw incomplete
        })
        return made
      })
      IORedis.mockImplementationOnce(() => {
        const made = client()
        made.on.mockImplementation((event, handler) => {
          if (event === "error") handler(new Error("EPIPE"))
        })
        return made
      })

      await round(async () => {
        const first = await waiting([{ connection: URL }]).catch(
          (error) => error,
        )
        const second = await waiting([{ connection: URL }]).catch(
          (error) => error,
        )
        expect(first).toBeInstanceOf(SampleIncompleteError)
        expect(second).toBeInstanceOf(SampleIncompleteError)
        expect(first.message).toBe("walk too slow (ECONNRESET)")
        expect(second.message).toBe("walk too slow (EPIPE)")
        expect(incomplete.message).toBe("walk too slow")
      })
      expect(clients[0].scan).toHaveBeenCalledTimes(1)
      expect(clients[1].scan).not.toHaveBeenCalled()
    })

    test("the next round walks again, and so does a sample outside a round", async () => {
      await round(() => waiting([{ connection: URL }]))
      await round(() => waiting([{ connection: URL }]))
      await waiting([{ connection: URL }])
      await waiting([{ connection: URL }])

      expect(clients.map((made) => made.scan.mock.calls.length)).toEqual([
        1, 1, 1, 1,
      ])
    })
  })

  describe("custom prefix", () => {
    function waitingWithPrefix(args, extra = {}) {
      return sample(
        args,
        ["wait"],
        (pipeline, key) => pipeline.llen(`${key}wait`),
        ([wait]) => Number(wait),
        extra,
      )
    }

    test("uses explicit prefix, else prefixEnv, else bull, trimming whitespace", async () => {
      await withEnv({ HIREFIRE_TEST_PREFIX: "  envapp  " }, async () => {
        await waitingWithPrefix(["default", { connection: URL }], {
          prefixEnv: "HIREFIRE_TEST_PREFIX",
        })
        await waitingWithPrefix(
          ["default", { connection: URL, prefix: "  custom  " }],
          { prefixEnv: "HIREFIRE_TEST_PREFIX" },
        )
        await waitingWithPrefix(
          ["default", { connection: URL, prefix: "   " }],
          { prefixEnv: "HIREFIRE_TEST_PREFIX" },
        )
      })
      await withEnv({ HIREFIRE_TEST_PREFIX: "   " }, async () => {
        await waitingWithPrefix(["default", { connection: URL }], {
          prefixEnv: "HIREFIRE_TEST_PREFIX",
        })
      })

      expect(clients.map((made) => made.commands)).toEqual([
        [["llen", "envapp:default:wait"]],
        [["llen", "custom:default:wait"]],
        [["llen", "envapp:default:wait"]],
        [["llen", "bull:default:wait"]],
      ])
    })

    test("escapes glob and regex metacharacters in custom prefixes during walks", async () => {
      const prefix = "{app}[1]*?.+"
      pages = [
        [
          "0",
          [
            "{app}[1]*?.+:default:wait",
            "{app}1xxX+:wrong:wait",
            "bull:other:wait",
          ],
        ],
      ]

      await waitingWithPrefix([{ connection: URL, prefix }])

      expect(clients[0].scan.mock.calls).toEqual([
        ["0", "MATCH", "{app}\\[1\\]\\*\\?.+:*", "COUNT", 1000],
      ])
      expect(clients[0].commands).toEqual([
        ["llen", "{app}[1]*?.+:default:wait"],
      ])
    })

    test("passes the resolved prefix to the absent handler", async () => {
      const absent = jest.fn(
        (queues, prefix) =>
          new Error(`missing ${queues.join(",")} @ ${prefix}`),
      )

      await expect(
        waitingWithPrefix([{ connection: URL, prefix: "myapp" }], { absent }),
      ).rejects.toThrow("missing  @ myapp")
      expect(absent).toHaveBeenCalledWith([], "myapp")
    })
  })
})
