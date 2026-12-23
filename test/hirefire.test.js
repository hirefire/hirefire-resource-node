const nock = require("nock")
const { freezeTime, silentLogger } = require("./support")
const { HireFire } = require("../dist/hirefire")
const Configuration = require("../dist/configuration")
const { Dispatcher } = require("../dist/dispatcher")

describe("HireFire", () => {
  const instances = []

  function createHireFire() {
    const hirefire = new HireFire()
    const reset = hirefire.reset.bind(hirefire)
    hirefire.reset = () => {
      const stopped = reset()
      hirefire.configuration.logger = silentLogger()
      return stopped
    }
    hirefire.configuration.logger = silentLogger()
    instances.push(hirefire)
    return hirefire
  }

  afterEach(async () => {
    for (const hirefire of instances) {
      try {
        await hirefire.reset()
      } catch {}
    }
    instances.length = 0
  })

  test("configure yields configuration", () => {
    const hirefire = createHireFire()
    let received
    hirefire.configure((config) => {
      received = config
    })
    expect(received).toBeInstanceOf(Configuration)
    expect(received).toBe(hirefire.configuration)
  })

  test("configure rejects a thenable callback without leaking rejections", async () => {
    const hirefire = createHireFire()
    const unhandled = []
    const onUnhandled = (error) => unhandled.push(error)
    process.on("unhandledRejection", onUnhandled)
    try {
      expect(() => hirefire.configure(async () => {})).toThrow(
        "HireFire.configure callbacks must be synchronous.",
      )
      expect(() =>
        hirefire.configure(async () => {
          throw new Error("async boom")
        }),
      ).toThrow("HireFire.configure callbacks must be synchronous.")
      await new Promise((resolve) => setImmediate(resolve))
      expect(unhandled).toEqual([])
    } finally {
      process.off("unhandledRejection", onUnhandled)
    }
  })

  test("boot is configure with empty function", () => {
    process.env.HIREFIRE_TOKEN = "test-token-value"
    const start = jest
      .spyOn(Dispatcher.prototype, "start")
      .mockReturnValue(true)

    const hirefire = createHireFire()
    const config = hirefire.boot()

    expect(config).toBe(hirefire.configuration)
    expect(start).toHaveBeenCalled()
  })

  test("configure starts dispatcher when token is set", () => {
    process.env.HIREFIRE_TOKEN = "test-token-value"
    const start = jest
      .spyOn(Dispatcher.prototype, "start")
      .mockReturnValue(true)

    const hirefire = createHireFire()
    process.env.DYNO = "web.1"
    hirefire.configure(() => {})

    expect(start).toHaveBeenCalled()
  })

  test("configure does not start dispatcher without token", () => {
    const start = jest
      .spyOn(Dispatcher.prototype, "start")
      .mockReturnValue(true)

    const hirefire = createHireFire()
    process.env.DYNO = "web.1"
    hirefire.configure(() => {})

    expect(start).not.toHaveBeenCalled()
  })

  test("configure does not start dispatcher with empty token", () => {
    process.env.HIREFIRE_TOKEN = ""
    const start = jest
      .spyOn(Dispatcher.prototype, "start")
      .mockReturnValue(true)

    const hirefire = createHireFire()
    process.env.DYNO = "web.1"
    hirefire.configure(() => {})

    expect(start).not.toHaveBeenCalled()
  })

  test("configure does not start dispatcher with whitespace only token", () => {
    process.env.HIREFIRE_TOKEN = "   "
    const start = jest
      .spyOn(Dispatcher.prototype, "start")
      .mockReturnValue(true)

    const hirefire = createHireFire()
    process.env.DYNO = "web.1"
    hirefire.configure(() => {})

    expect(start).not.toHaveBeenCalled()
  })

  test("configure does not start dispatcher when token is forced empty", () => {
    process.env.HIREFIRE_TOKEN = "from-env"
    const start = jest
      .spyOn(Dispatcher.prototype, "start")
      .mockReturnValue(true)

    const hirefire = createHireFire()
    hirefire.configure((config) => {
      config.token = ""
      process.env.DYNO = "web.1"
    })

    expect(start).not.toHaveBeenCalled()
  })

  test("reset stops dispatcher and replaces configuration", async () => {
    const hirefire = createHireFire()
    process.env.DYNO = "web.1"
    const stop = jest.spyOn(hirefire.configuration.dispatcher, "stop")
    const previous = hirefire.configuration

    await hirefire.reset()

    expect(stop).toHaveBeenCalled()
    expect(hirefire.configuration).not.toBe(previous)
  })

  test("reset final-flushes old configuration buffer after swap", async () => {
    process.env.HIREFIRE_TOKEN = "test-token-value"
    nock("https://data.hirefire.io")
      .persist()
      .post("/metrics/lease")
      .reply(200, "", {
        "HireFire-Lease-Granted": "false",
      })
    const bodies = []
    const swapped = []
    let previous
    nock("https://data.hirefire.io")
      .persist()
      .post("/metrics/ingest")
      .reply(function (_uri, body) {
        swapped.push(hirefire.configuration !== previous)
        bodies.push(body)
        return [200]
      })

    const hirefire = createHireFire()
    hirefire.configure(() => {
      process.env.DYNO = "web.1"
    })
    previous = hirefire.configuration
    freezeTime(1000)
    previous.buffer.sample("web", "rqt", 7)

    await hirefire.reset()

    expect(hirefire.configuration).not.toBe(previous)
    expect(swapped).toEqual([true])
    expect(bodies).toContainEqual([
      { name: "web", metrics: { rqt: { 1000: [7, 1] } } },
    ])
    expect(Object.keys(hirefire.configuration.buffer.flush())).toHaveLength(0)
  })

  test("reset answers whether it stopped a client that ran", async () => {
    const hirefire = createHireFire()
    expect(await hirefire.reset()).toBe(false)

    hirefire.configure((config) => {
      config.token = "test-token-value"
    })
    expect(await hirefire.reset()).toBe(true)
    expect(await hirefire.reset()).toBe(false)
  })

  test("reset is swap then stop", async () => {
    const hirefire = createHireFire()
    const previous = hirefire.configuration
    const stop = jest.fn(async () => true)
    previous._dispatcher = {
      stop,
      start: () => true,
    }

    const resetPromise = hirefire.reset()
    expect(hirefire.configuration).not.toBe(previous)
    await resetPromise
    expect(stop).toHaveBeenCalled()
  })

  test("boot without token does not start dispatcher", () => {
    const start = jest.spyOn(Dispatcher.prototype, "start")
    const hirefire = createHireFire()
    hirefire.boot()
    expect(start).not.toHaveBeenCalled()
  })

  test("configure token assignment registers job queue and starts dispatcher", () => {
    const start = jest
      .spyOn(Dispatcher.prototype, "start")
      .mockReturnValue(true)
    const hirefire = createHireFire()
    hirefire.configure((config) => {
      config.token = "inline-token"
      config.dyno("worker", () => 1)
    })
    expect(hirefire.configuration.jobQueues.findByName("worker")).not.toBeNull()
    expect(start).toHaveBeenCalled()
  })
})
