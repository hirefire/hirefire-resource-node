const { freezeTime, capture } = require("../support")
const nock = require("nock")
const HireFire = require("../../dist")
const { Sender } = require("../../dist/dispatcher/sender")
const Payload = require("../../dist/dispatcher/payload")
const { Usage } = require("../../dist/source/cpu/usage")

const BASE = "https://data.hirefire.io"

describe("Sender", () => {
  let lines

  beforeEach(() => {
    process.env.HIREFIRE_TOKEN = "test-token-value"
    lines = capture()
  })

  function config() {
    return HireFire.configuration
  }

  function makeSender(tracing = () => false) {
    return new Sender(config(), tracing)
  }

  function captureIngest(status = 200, headers = {}) {
    const bodies = []
    nock(BASE)
      .persist()
      .post("/metrics/ingest")
      .reply(function (_uri, body) {
        bodies.push(body)
        return [status, "", headers]
      })
    return bodies
  }

  test("dispatches web metrics with mean/count and backfills skipped seconds up to cap", async () => {
    process.env.DYNO = "web.1"
    const bodies = captureIngest()
    const sender = makeSender()

    freezeTime(1000)
    config().buffer.sample("web", "rqt", 12)
    config().buffer.sample("web", "rqt", 8)
    await sender.report()

    expect(bodies[0]).toEqual([
      { name: "web", metrics: { rqt: { 1000: [10, 2] } } },
    ])

    freezeTime(1003)
    await sender.report()
    expect(bodies[1][0].metrics.rqt).toEqual({
      1001: [],
      1002: [],
      1003: [],
    })

    freezeTime(1200)
    await sender.report()
    expect(Object.keys(bodies[2][0].metrics.rqt)).toHaveLength(61)
  })

  test("a pass claims no empty second after the one it is given, and the next pass claims the rest", async () => {
    process.env.DYNO = "web.1"
    const bodies = captureIngest()
    const sender = makeSender()
    freezeTime(1000)
    await sender.report()

    config().buffer.sample("web", "rqt", 1)
    freezeTime(1004)
    await sender.report(1000)
    config().buffer.sample("web", "rqt", 4000)
    freezeTime(1008)
    await sender.report(1004)
    freezeTime(1009)
    await sender.report()

    expect(bodies.map(([web]) => web.metrics.rqt)).toEqual([
      { 1000: [] },
      { 1000: [1, 1] },
      { 1001: [], 1002: [], 1003: [], 1004: [4000, 1] },
      { 1005: [], 1006: [], 1007: [], 1008: [], 1009: [] },
    ])
  })

  test("a pass that is given a second already claimed sends no empty second", async () => {
    process.env.DYNO = "web.1"
    const bodies = captureIngest()
    const sender = makeSender()
    freezeTime(1000)
    await sender.report()

    freezeTime(1002)
    await sender.report(1000)
    freezeTime(1003)
    await sender.report()

    expect(bodies.map(([web]) => web.metrics.rqt)).toEqual([
      { 1000: [] },
      undefined,
      { 1001: [], 1002: [], 1003: [] },
    ])
  })

  test("nothing is sent when nothing is buffered and no liveness or cpu resolves", async () => {
    const bodies = captureIngest()
    const sender = makeSender()

    freezeTime(1000)
    await sender.report()

    expect(bodies).toEqual([])
  })

  test("honors dispatch frequency header, clamps to maximum, ignores invalid values, and follows monotonic clock", async () => {
    process.env.DYNO = "web.1"
    const bodies = []
    nock(BASE)
      .post("/metrics/ingest")
      .reply(function (_uri, body) {
        bodies.push(body)
        return [200, "", { "HireFire-Dispatch-Frequency": "5" }]
      })
      .post("/metrics/ingest")
      .reply(function (_uri, body) {
        bodies.push(body)
        return [200, "", { "HireFire-Dispatch-Frequency": "999" }]
      })
      .post("/metrics/ingest")
      .reply(function (_uri, body) {
        bodies.push(body)
        return [200, "", { "HireFire-Dispatch-Frequency": "nonsense" }]
      })
      .post("/metrics/ingest")
      .reply(function (_uri, body) {
        bodies.push(body)
        return [200]
      })

    const sender = makeSender()
    freezeTime(1000)
    await sender.report()
    expect(bodies).toHaveLength(1)

    jest.spyOn(Date, "now").mockReturnValue(2000 * 1000)
    jest.spyOn(performance, "now").mockReturnValue(1004 * 1000)
    await sender.report()
    expect(bodies).toHaveLength(1)

    jest.spyOn(performance, "now").mockReturnValue(1005 * 1000)
    await sender.report()
    expect(bodies).toHaveLength(2)

    jest.spyOn(performance, "now").mockReturnValue(1034 * 1000)
    await sender.report()
    expect(bodies).toHaveLength(2)

    jest.spyOn(performance, "now").mockReturnValue(1035 * 1000)
    await sender.report()
    expect(bodies).toHaveLength(3)

    jest.spyOn(performance, "now").mockReturnValue(1064 * 1000)
    await sender.report()
    expect(bodies).toHaveLength(3)

    jest.spyOn(performance, "now").mockReturnValue(1065 * 1000)
    await sender.report()
    expect(bodies).toHaveLength(4)
  })

  test("repopulates only rqt on dispatch failure while live, tracks failing state, and backs off", async () => {
    process.env.DYNO = "web.1"
    nock(BASE).post("/metrics/ingest").reply(500)
    const bodies = captureIngest()
    const sender = makeSender()

    freezeTime(1000)
    config().buffer.sample("web", "rqt", 15)
    config().buffer.sample("web", "cpu", 25)
    config().buffer.sample("worker", "jql", 3)
    await sender.report()

    expect(sender.failing).toBe(true)
    expect(bodies).toHaveLength(0)

    freezeTime(1001)
    await sender.report()
    expect(bodies).toHaveLength(0)

    freezeTime(1002)
    await sender.report()
    expect(sender.failing).toBe(false)
    expect(bodies).toHaveLength(1)
    expect(bodies[0][0].metrics.rqt).toEqual({
      1000: [15, 1],
      1002: [],
    })
    expect(bodies[0][0].metrics.cpu?.[1000]).toBeUndefined()
    expect(bodies[0].find((e) => e.name === "worker")).toBeUndefined()
  })

  test("halt stops regular dispatches, flush still sends, and failed flush after halt drops samples", async () => {
    process.env.DYNO = "web.1"
    const sender = makeSender()
    freezeTime(1000)
    config().buffer.sample("web", "rqt", 10)
    sender.halt()

    await sender.report()
    expect(config().buffer.flush().web.rqt).toEqual({
      1000: { sum: 10, count: 1 },
    })

    config().buffer.sample("web", "rqt", 10)
    const scope = nock(BASE).post("/metrics/ingest").reply(500)
    await sender.flush()
    expect(scope.isDone()).toBe(true)
    expect(config().buffer.flush()).toEqual({})
  })

  test("finish skips final flush when failing and flushes then closes when healthy", async () => {
    process.env.DYNO = "web.1"
    const sender = makeSender()
    nock(BASE).post("/metrics/ingest").reply(500)
    freezeTime(1000)
    await sender.report()

    const flush = jest.spyOn(sender, "flush")
    const close = jest.spyOn(sender, "close").mockResolvedValue()
    await sender.finish()
    expect(flush).not.toHaveBeenCalled()
    expect(close).toHaveBeenCalledTimes(1)
    expect(lines).toContainEqual([
      "warn",
      "[HireFire] The last dispatch failed. The final flush is skipped.",
    ])

    const healthy = makeSender()
    const bodies = captureIngest()
    const healthyClose = jest.spyOn(healthy, "close").mockResolvedValue()
    await healthy.finish()
    expect(bodies).toHaveLength(1)
    expect(healthyClose).toHaveBeenCalledTimes(1)
  })

  test("drops client-side oversized payloads and 413 server rejections while advancing watermark", async () => {
    process.env.DYNO = "web.1"
    const bodies = captureIngest()
    const sender = makeSender()

    freezeTime(1000)
    config().buffer.sample("x".repeat(Sender.PAYLOAD_SIZE_LIMIT), "rqt", 1)
    await sender.flush()
    expect(bodies).toHaveLength(0)
    expect(
      lines.some(
        ([level, msg]) =>
          level === "error" && msg.includes("exceeds the 131072-byte limit"),
      ),
    ).toBe(true)

    freezeTime(1001)
    await sender.flush()
    expect(bodies[0]).toEqual([{ name: "web", metrics: { rqt: { 1001: [] } } }])

    nock.cleanAll()
    nock(BASE).post("/metrics/ingest").reply(413)
    freezeTime(1002)
    config().buffer.sample("web", "rqt", 9)
    await sender.flush()
    expect(
      lines.some(
        ([level, msg]) =>
          level === "error" && msg.includes("server rejected (413)"),
      ),
    ).toBe(true)

    const after413 = captureIngest()
    freezeTime(1003)
    await sender.flush()
    expect(after413).toEqual([
      [{ name: "web", metrics: { rqt: { 1003: [] } } }],
    ])
  })

  test("401 unauthorized resets dispatch failures silently and does not recover payload drops", async () => {
    process.env.DYNO = "web.1"
    const sender = makeSender(() => true)

    nock(BASE)
      .post("/metrics/ingest")
      .reply(500)
      .post("/metrics/ingest")
      .reply(500)
      .post("/metrics/ingest")
      .reply(401)
      .post("/metrics/ingest")
      .reply(413)
      .post("/metrics/ingest")
      .reply(413)
      .post("/metrics/ingest")
      .reply(401)

    freezeTime(1000)
    await sender.report()
    freezeTime(1002)
    await sender.report()
    expect(sender.failing).toBe(true)

    sender.trace({ wave_ms: 1, ops: [] })
    freezeTime(1006)
    await sender.report()

    expect(sender.failing).toBe(false)
    expect(lines.filter(([, m]) => m.includes("recovered"))).toEqual([])

    freezeTime(1007)
    await sender.report()
    freezeTime(1008)
    await sender.report()
    freezeTime(1009)
    await sender.report()

    expect(lines.filter(([, m]) => m.includes("recovered"))).toEqual([])

    const bodies = captureIngest()
    freezeTime(1010)
    await sender.report()

    expect(bodies).toHaveLength(1)
    expect(bodies[0][0].metrics.rqt).toEqual({ 1010: [] })
    expect(bodies[0][0].sample_trace).toBeUndefined()
    expect(lines.filter(([, m]) => m.includes("recovered"))).toEqual([
      ["info", "[HireFire] Metrics payload recovered after 2 failed attempts."],
    ])
  })

  test("strips sample trace when trace pushes payload over the limit and clears trace after send", async () => {
    process.env.DYNO = "web.1"
    const bodies = captureIngest()
    const sender = makeSender(() => true)
    const withoutTrace = jest.spyOn(Payload, "withoutTrace")

    freezeTime(1000)
    sender.trace({
      duration: 5,
      ops: [
        {
          name: "w",
          strategy: "jqs",
          detail: "x".repeat(Sender.PAYLOAD_SIZE_LIMIT),
        },
      ],
    })
    await sender.flush()

    expect(bodies).toHaveLength(1)
    expect(bodies[0][0].sample_trace).toBeUndefined()
    expect(withoutTrace).toHaveBeenCalledTimes(1)

    freezeTime(1001)
    await sender.flush()
    expect(bodies[1][0].sample_trace).toBeUndefined()
    expect(withoutTrace).toHaveBeenCalledTimes(1)

    freezeTime(1002)
    sender.trace({ duration: 5, ops: [] })
    await sender.flush()
    expect(bodies[2][0].sample_trace).toEqual({ duration: 5, ops: [] })

    freezeTime(1003)
    await sender.flush()
    expect(bodies[3][0].sample_trace).toBeUndefined()
    expect(withoutTrace).toHaveBeenCalledTimes(1)
  })

  test("falls back to untraced payload when JSON encoding a traced payload throws", async () => {
    process.env.DYNO = "web.1"
    const bodies = captureIngest()
    const sender = makeSender(() => true)
    const withoutTrace = jest.spyOn(Payload, "withoutTrace")

    const cyclic = {}
    cyclic.self = cyclic
    freezeTime(1000)
    sender.trace(cyclic)
    await sender.flush()

    expect(bodies).toHaveLength(1)
    expect(bodies[0]).toEqual([{ name: "web", metrics: { rqt: { 1000: [] } } }])
    expect(bodies[0][0].sample_trace).toBeUndefined()
    expect(withoutTrace).toHaveBeenCalledTimes(1)

    freezeTime(1001)
    sender.trace({
      toJSON() {
        throw new RangeError("too deep")
      },
    })
    await sender.flush()

    expect(bodies).toHaveLength(2)
    expect(bodies[1]).toEqual([{ name: "web", metrics: { rqt: { 1001: [] } } }])
    expect(withoutTrace).toHaveBeenCalledTimes(2)

    freezeTime(1002)
    await sender.flush()
    expect(bodies).toHaveLength(3)
    expect(withoutTrace).toHaveBeenCalledTimes(2)
  })

  test("rethrows JSON encoding failures when no sample trace is attached", async () => {
    process.env.DYNO = "web.1"
    const bodies = captureIngest()
    const sender = makeSender(() => false)

    jest.spyOn(JSON, "stringify").mockImplementationOnce(() => {
      throw new TypeError("encode failed")
    })
    freezeTime(1000)
    config().buffer.sample("web", "rqt", 7)
    await sender.report()

    expect(bodies).toHaveLength(0)
    expect(sender.failing).toBe(true)
    expect(config().buffer.flush().web.rqt).toEqual({
      1000: { sum: 7, count: 1 },
    })
  })

  test("isolates failing CPU sources, logs once per minute, and survives activeCpuSources or buffer errors", async () => {
    process.env.HIREFIRE_SERVICE_NAME = "clock"
    captureIngest()
    const sender = makeSender()

    const failingSource = {
      name: "bad",
      sample() {
        throw new Error("cpu read failed")
      },
    }
    const okSource = { name: "good", sample: jest.fn() }
    jest
      .spyOn(config(), "activeCpuSources")
      .mockReturnValue([failingSource, okSource])

    freezeTime(1000)
    await sender.report()
    expect(okSource.sample).toHaveBeenCalledTimes(1)
    expect(
      lines.filter(([, m]) => m.includes("CPU sample error:")),
    ).toHaveLength(1)

    freezeTime(1010)
    await sender.report()
    expect(
      lines.filter(([, m]) => m.includes("CPU sample error:")),
    ).toHaveLength(1)

    jest.spyOn(config(), "activeCpuSources").mockImplementation(() => {
      throw new Error("list cpu boom")
    })
    freezeTime(1015)
    await sender.report()
    expect(lines).toContainEqual(["error", "[HireFire] Error: list cpu boom"])

    jest.spyOn(config(), "activeCpuSources").mockReturnValue([])
    jest.spyOn(Payload, "build").mockImplementationOnce(() => {
      throw new Error("payload boom")
    })
    freezeTime(1020)
    config().buffer.sample("web", "rqt", 5)
    await sender.flush()
    expect(config().buffer.flush().web.rqt).toEqual({
      1020: { sum: 5, count: 1 },
    })
  })

  test("samples CPU across baseline then delta ticks and logs verbose payloads and out-of-range omissions", async () => {
    process.env.HIREFIRE_SERVICE_NAME = "clock"
    process.env.HIREFIRE_VERBOSE = "1"
    const readings = [
      { seconds: 10, source: "cgroupV2" },
      { seconds: 10.5, source: "cgroupV2" },
    ]
    jest.spyOn(Usage, "reading").mockImplementation(() => readings.shift())
    jest.spyOn(Usage, "availableCpus").mockReturnValue(1)
    const bodies = captureIngest()
    const sender = makeSender()

    freezeTime(1000)
    await sender.report()
    expect(bodies).toHaveLength(0)

    freezeTime(1001)
    config().buffer.sample("bad\nname", "jqs", 1e16)
    await sender.report()
    expect(bodies[0]).toEqual([
      { name: "clock", metrics: { cpu: { 1001: 50 } } },
    ])
    expect(
      lines.some(
        ([lvl, m]) => lvl === "info" && m.includes("Dispatching metrics:"),
      ),
    ).toBe(true)
    expect(lines).toContainEqual([
      "error",
      '[HireFire] Omitting jqs seconds of "bad\\nname": a value is out of range.',
    ])
  })

  test("escapes line-breaking characters in verbose Dispatching metrics log lines without altering the body", async () => {
    process.env.HIREFIRE_VERBOSE = "1"
    const bodies = captureIngest()
    const sender = makeSender()

    freezeTime(1000)
    config().buffer.sample("worker\u2028a\u2029b\x85c", "jqs", 4)
    await sender.flush()

    expect(bodies).toEqual([
      [{ name: "worker\u2028a\u2029b\x85c", metrics: { jqs: { 1000: 4 } } }],
    ])
    expect(lines).toContainEqual([
      "info",
      '[HireFire] Dispatching metrics: [{"name":"worker\\u2028a\\u2029b\\x85c","metrics":{"jqs":{"1000":4}}}]',
    ])
  })
})
