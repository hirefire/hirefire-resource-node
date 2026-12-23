const { freezeTime, capture, planAdapter } = require("../support")
const nock = require("nock")
const HireFire = require("../../dist")
const { Plan } = require("../../dist/plan")
const { Loop } = require("../../dist/dispatcher/loop")
const { Session } = require("../../dist/dispatcher/session")
const { Host } = require("../../dist/host")
const { Thread } = require("../../dist/dispatcher/thread")

const BASE = "https://data.hirefire.io"

describe("Session", () => {
  let lines

  beforeEach(() => {
    process.env.HIREFIRE_TOKEN = "test-token-value"
    lines = capture()
  })

  function config() {
    return HireFire.configuration
  }

  function stubLease(granted = true, body = "", headers = {}) {
    nock(BASE)
      .persist()
      .post("/metrics/lease")
      .reply(200, body, {
        "HireFire-Lease-Granted": String(granted),
        "HireFire-Sample-Frequency": "15",
        "HireFire-Lease-TTL": "15",
        ...headers,
      })
  }

  function captureIngest() {
    const bodies = []
    nock(BASE)
      .persist()
      .post("/metrics/ingest")
      .reply(function (_uri, body) {
        bodies.push(body)
        return [200]
      })
    return bodies
  }

  async function jobQueuePass(session) {
    await session.renew()
    await session.sample()
  }

  test("does not allocate Sender before start when Thread.start succeeds", () => {
    const fakeThread = {
      halt: jest.fn(),
      close: jest.fn(),
      report: jest.fn(),
      finish: jest.fn(),
    }
    jest.spyOn(Thread, "start").mockReturnValue(fakeThread)
    const session = new Session(config())
    expect(session._sender).toBeNull()

    session.start()
    expect(session._sender).toBe(fakeThread)
    session.halt()
    session.abandon()
  })

  test("a pass that comes late claims no empty second after the last request, and one on time does", async () => {
    const report = jest.fn()
    jest.spyOn(Thread, "start").mockReturnValue({ halt() {}, report })
    jest.spyOn(Loop.prototype, "cycle").mockImplementation(async (pass) => {
      await pass(false)
      await pass(true)
    })
    const session = new Session(config())
    freezeTime(1000)
    config().buffer.sample("web", "rqt", 5)
    freezeTime(1012)

    await session.start().join(1)

    expect(report.mock.calls).toEqual([[undefined], [1000]])
  })

  test("a request that an earlier pass sent holds the empty seconds of a block for up to a minute", () => {
    const report = jest.fn()
    const session = new Session(config())
    session._sender = { report }
    freezeTime(1000)
    session.report(true)
    config().buffer.sample("web", "rqt", 5)
    config().buffer.flush()

    freezeTime(1012)
    session.report(true)
    freezeTime(1059)
    session.report(true)
    freezeTime(1060)
    session.report(true)

    expect(report.mock.calls).toEqual([
      [undefined],
      [1000],
      [1000],
      [undefined],
    ])
  })

  test("the trace of a round goes to the sender that is current when the round ends", async () => {
    const session = new Session(config())
    let finishRound
    session._lease._granted = true
    session._lease.sampleIfDue = (round) => round()
    session._sampler.round = () =>
      new Promise((resolve) => {
        finishRound = resolve
      })
    const failed = { trace: jest.fn() }
    const current = { trace: jest.fn() }
    session._sender = failed

    const sampling = session.sample()
    session._sender = current
    finishRound({ entries: [] })
    await sampling

    expect(failed.trace).not.toHaveBeenCalled()
    expect(current.trace).toHaveBeenCalledWith({ entries: [] })
  })

  test("a retiring sample round does not post its trace after halt or lease loss", async () => {
    for (const retire of [
      (session) => session.halt(),
      (session) => session._lease.demote(),
    ]) {
      const session = new Session(config())
      let finishRound
      session._lease._granted = true
      session._lease.sampleIfDue = (round) => round()
      session._sampler.round = () =>
        new Promise((resolve) => {
          finishRound = resolve
        })
      const sender = { trace: jest.fn(), halt: jest.fn() }
      session._sender = sender

      const sampling = session.sample()
      retire(session)
      finishRound({ wave_ms: 1, ops: [] })
      await sampling

      expect(sender.trace).not.toHaveBeenCalled()
    }
  })

  test("abandon swallows close rejections from both thread and event-loop senders", async () => {
    const unhandled = []
    const onUnhandled = (error) => unhandled.push(error)
    process.on("unhandledRejection", onUnhandled)
    try {
      const threadSession = new Session(config())
      const thread = Object.create(Thread.prototype)
      thread.close = jest.fn(() => Promise.reject(new Error("thread close")))
      threadSession._sender = thread
      threadSession.abandon()

      const loopSession = new Session(config())
      loopSession._sender = {
        close: jest.fn(() => Promise.reject(new Error("sender close"))),
      }
      loopSession._dispatchLoop = Promise.resolve()
      loopSession.abandon()

      await new Promise((resolve) => setImmediate(resolve))
      expect(thread.close).toHaveBeenCalledTimes(1)
      expect(loopSession._sender.close).toHaveBeenCalledTimes(1)
      expect(unhandled).toEqual([])
    } finally {
      process.off("unhandledRejection", onUnhandled)
    }
  })

  test("hold demotion logs and allows web dispatch to continue", async () => {
    process.env.DYNO = "web.1"
    const bodies = captureIngest()
    stubLease(
      true,
      JSON.stringify({
        version: 1,
        job_queues: [{ name: "worker", strategy: "jqs", adapter: "unknown" }],
      }),
    )
    const session = new Session(config())

    freezeTime(1000)
    await jobQueuePass(session)
    await session.report()

    expect(session._lease.granted()).toBe(false)
    expect(lines).toContainEqual([
      "info",
      "[HireFire] Lease grant dropped: this process cannot sample the plan " +
        "(no local job-queue samplers and no executable plan adapter).",
    ])
    expect(bodies).toHaveLength(1)
    expect(bodies[0]).toEqual([{ name: "web", metrics: { rqt: { 1000: [] } } }])
  })

  test("lease unauthorized does not log an error and lease failure logs once via FailureLog", async () => {
    config().dyno("worker", () => 1)
    nock(BASE).post("/metrics/lease").reply(401)
    const session = new Session(config())

    freezeTime(1000)
    await session.renew()
    expect(lines.filter(([level]) => level === "error")).toEqual([])

    nock(BASE).post("/metrics/lease").reply(500)
    freezeTime(1015)
    await session.renew()
    expect(
      lines.filter(
        ([level, msg]) => level === "error" && msg.includes("Lease request"),
      ),
    ).toHaveLength(1)
  })

  test("lease unauthorized resets lease failures silently", async () => {
    config().dyno("worker", () => 1)
    nock(BASE)
      .post("/metrics/lease")
      .reply(500)
      .post("/metrics/lease")
      .reply(500)
      .post("/metrics/lease")
      .reply(401)
      .post("/metrics/lease")
      .reply(200, "", { "HireFire-Lease-Granted": "false" })
      .post("/metrics/lease")
      .reply(500)
      .post("/metrics/lease")
      .reply(401)
      .post("/metrics/lease")
      .reply(500)
    const session = new Session(config())

    freezeTime(1000)
    await session.renew()
    freezeTime(1005)
    await session.renew()
    freezeTime(1015)
    await session.renew()
    freezeTime(1030)
    await session.renew()
    freezeTime(1045)
    await session.renew()

    expect(lines.filter(([, msg]) => msg.includes("recovered"))).toEqual([])
    expect(lines.filter(([level]) => level === "error")).toHaveLength(1)

    freezeTime(1060)
    await session.renew()
    freezeTime(1075)
    await session.renew()
    freezeTime(1090)
    await session.renew()

    const errorLine = [
      "error",
      "[HireFire] Lease request error: RequestError: Lease request failed with 500 status.",
    ]
    expect(lines.filter(([level]) => level === "error")).toEqual([
      errorLine,
      errorLine,
      errorLine,
    ])
  })

  test("dispatch tick does not run job queue sampling and sample round dispatches on next flush", async () => {
    process.env.DYNO = "web.1"
    config().dyno("worker", () => 42)
    stubLease(
      true,
      JSON.stringify({
        version: 1,
        job_queues: [{ name: "worker", strategy: "jql" }],
      }),
    )
    const bodies = captureIngest()
    const session = new Session(config())

    freezeTime(1000)
    await session.report()
    expect(bodies[0]).toEqual([{ name: "web", metrics: { rqt: { 1000: [] } } }])

    await jobQueuePass(session)
    freezeTime(1001)
    await session.report()
    expect(bodies[1].find((e) => e.name === "worker")).toEqual({
      name: "worker",
      metrics: { jql: { 1000: 42 } },
    })
  })

  test("does not start sample loop if halted before lease renew resolves", async () => {
    config().dyno("worker", () => 1)
    const session = new Session(config())
    let resolveRenew
    session.renew = () =>
      new Promise((resolve) => {
        resolveRenew = () => {
          session._lease._granted = true
          resolve()
        }
      })
    const ensureSample = jest.spyOn(session, "_ensureSampleLoop")

    const loop = session._runLeaseLoop()
    session.halt()
    resolveRenew()
    await loop

    expect(ensureSample).not.toHaveBeenCalled()
  })

  describe("with the lease and a plan that asks for a trace", () => {
    let bodies
    let leases
    let grant

    beforeEach(() => {
      process.env.DYNO = "web.1"
      leases = []
      grant = {
        trace: true,
        job_queues: [
          { name: "worker", strategy: "jqs" },
          { name: "mailer", strategy: "jqs" },
        ],
      }
      nock(BASE)
        .persist()
        .post("/metrics/lease")
        .reply(function () {
          leases.push(this.req.headers["hirefire-process-id"])
          return [
            200,
            JSON.stringify(grant),
            {
              "HireFire-Lease-Granted": "true",
              "HireFire-Sample-Frequency": "15",
              "HireFire-Lease-TTL": "15",
            },
          ]
        })
    })

    function traces() {
      return bodies.map((body) => body[0].sample_trace?.ops.length ?? null)
    }

    test("the trace of a round that ends during a dispatch is sent with the next payload", async () => {
      config().dyno("worker", () => 1)
      const session = new Session(config())
      bodies = []
      nock(BASE)
        .persist()
        .post("/metrics/ingest")
        .reply(function (_uri, body, callback) {
          bodies.push(body)
          if (bodies.length > 1) return callback(null, [200])
          freezeTime(1015)
          grant.job_queues = [{ name: "worker", strategy: "jqs" }]
          jobQueuePass(session).then(() => callback(null, [200]))
        })

      freezeTime(1000)
      await jobQueuePass(session)
      await session.flush()
      freezeTime(1016)
      await session.flush()
      freezeTime(1017)
      await session.flush()

      expect(traces()).toEqual([2, 1, null])
    })

    test("a trace sent with a payload the server calls too large is not sent again", async () => {
      config().dyno("worker", () => 1)
      const session = new Session(config())
      nock(BASE).post("/metrics/ingest").reply(413)
      bodies = captureIngest()

      freezeTime(1000)
      await jobQueuePass(session)
      await session.flush()
      freezeTime(1001)
      await session.flush()

      expect(traces()).toEqual([null])
    })

    test("a session halted during a round samples no further entry and drops its trace", async () => {
      const mailer = jest.fn(() => 2)
      const session = new Session(config())
      config().dyno("worker", () => {
        session.halt()
        return 1
      })
      config().dyno("mailer", mailer)
      bodies = captureIngest()

      freezeTime(1000)
      await jobQueuePass(session)
      await session.flush()

      expect(mailer).not.toHaveBeenCalled()
      expect(traces()).toEqual([null])
      expect(bodies[0].map((entry) => entry.name)).toEqual(["web"])
    })

    describe("and a sampler that does not return", () => {
      let release
      let session
      let round

      beforeEach(async () => {
        config().dyno(
          "worker",
          () => new Promise((resolve) => (release = resolve)),
        )
        grant.job_queues = [{ name: "worker", strategy: "jqs" }]
        session = new Session(config())
        freezeTime(1000)
        await session.renew()
        round = session.sample()
      })

      function warnings() {
        return lines
          .filter(([level]) => level === "warn")
          .map(([, message]) => message)
      }

      test("renews lease while running within limit and keeps its sample", async () => {
        bodies = captureIngest()
        freezeTime(1015)
        await session.renew()
        freezeTime(1060)
        await session.renew()

        expect(leases).toHaveLength(3)
        expect(new Set(leases).size).toBe(1)
        expect(warnings()).toEqual([])

        release(4)
        await round
        await session.flush()
        expect(
          bodies[0].find((entry) => entry.name === "worker").metrics,
        ).toEqual({ jqs: { 1060: 4 } })
      })

      test("gives up lease and drops samples once round exceeds limit until sampler returns", async () => {
        bodies = captureIngest()
        freezeTime(1060.001)
        await session.renew()
        freezeTime(1075)
        await session.renew()

        expect(leases).toHaveLength(1)
        expect(warnings()).toEqual([
          "[HireFire] A job queue sample round has run for more than 60 seconds. " +
            "The lease is released so that another process can sample.",
        ])

        release(4)
        await round
        await session.flush()
        expect(bodies[0].map((entry) => entry.name)).toEqual(["web"])
        expect(bodies[0][0].sample_trace).toBeUndefined()

        await session.renew()
        expect(leases).toHaveLength(2)
        expect(warnings()).toHaveLength(1)
      })
    })
  })

  describe("the hold of the first pass", () => {
    function heldSeconds(session) {
      const start = jest.spyOn(Thread, "start").mockReturnValue(null)
      session.start()
      session.halt()
      return start.mock.calls[0][3]
    }

    test("is a second in a web process that has served no request", () => {
      process.env.DYNO = "web.1"
      expect(heldSeconds(new Session(config()))).toBe(Session.PREFORK_WAIT)
    })

    test("is a second in a worker thread that may still hand over to the main thread", () => {
      jest.spyOn(Host, "mayHandOver").mockReturnValue(true)
      config().dyno("worker", () => 1)
      expect(heldSeconds(new Session(config()))).toBe(Session.PREFORK_WAIT)
    })

    test("is none in another process that is no web process", () => {
      jest.spyOn(Host, "mayHandOver").mockReturnValue(false)
      config().dyno("worker", () => 1)
      expect(heldSeconds(new Session(config()))).toBe(0)
    })

    test("is none once the process has served a request, wherever it runs", () => {
      process.env.DYNO = "web.1"
      jest.spyOn(Host, "mayHandOver").mockReturnValue(true)
      const session = new Session(config())
      config()._httpActive = true
      expect(heldSeconds(session)).toBe(0)
    })
  })

  test("warns once when a job library is installed without its driver and does not join the lease race", () => {
    for (const key of Object.keys(Plan.ADAPTERS)) delete Plan.ADAPTERS[key]
    Plan.ADAPTERS.single = planAdapter(
      {},
      { packages: ["nock", "hirefire-no-such-driver"] },
    )
    Plan.ADAPTERS.pair = planAdapter(
      {},
      { packages: ["jest", "hirefire-no-driver-a", "hirefire-no-driver-b"] },
    )
    Plan.ADAPTERS.absent = planAdapter(
      {},
      { packages: ["hirefire-no-such-lib", "hirefire-no-such-driver"] },
    )

    const session = new Session(config())
    session._ensureLeaseLoop()
    session._ensureLeaseLoop()
    new Session(config())._ensureLeaseLoop()

    expect(session._leaseLoop).toBeNull()
    expect(lines.filter(([level]) => level === "warn")).toEqual([
      [
        "warn",
        '[HireFire] "nock" is installed, but HireFire reads its queues through ' +
          '"hirefire-no-such-driver", which this process cannot load. ' +
          'Add it to the app to sample "nock" queues.',
      ],
      [
        "warn",
        '[HireFire] "jest" is installed, but HireFire reads its queues through ' +
          '"hirefire-no-driver-a" and "hirefire-no-driver-b", which this process cannot load. ' +
          'Add them to the app to sample "jest" queues.',
      ],
    ])
  })
})
