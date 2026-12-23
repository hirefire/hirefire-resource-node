const { freezeTime } = require("./support")
const { MetricsBuffer } = require("../dist/buffer")

describe("MetricsBuffer", () => {
  let buffer

  beforeEach(() => {
    buffer = new MetricsBuffer()
  })

  test("sample rqt accumulates sum and count", () => {
    freezeTime(100)
    buffer.sample("web", "rqt", 10)
    buffer.sample("web", "rqt", 20)
    buffer.sample("web", "rqt", 30)
    const data = buffer.flush()
    expect(data.web.rqt[100]).toEqual({ sum: 60, count: 3 })
  })

  test("discard clears every series", () => {
    freezeTime(100)
    buffer.sample("web", "rqt", 7)
    buffer.sample("worker", "jql", 5)
    buffer.discard()
    expect(Object.keys(buffer.flush())).toHaveLength(0)
  })

  test("rqt caps count at sample count limit", () => {
    freezeTime(100)
    const series = buffer._seriesFor("web", "rqt")
    series[100] = { sum: 0, count: MetricsBuffer.SAMPLE_COUNT_LIMIT }
    buffer.sample("web", "rqt", 1)
    const bucket = buffer.flush().web.rqt[100]
    expect(bucket.count).toBe(MetricsBuffer.SAMPLE_COUNT_LIMIT)
    expect(bucket.sum).toBeCloseTo(0, 4)
  })

  test("sample ignores non finite and non numeric", () => {
    freezeTime(100)
    buffer.sample("web", "rqt", NaN)
    buffer.sample("web", "rqt", Infinity)
    buffer.sample("web", "cpu", "nope")
    buffer.sample("web", "rqt", 5)
    const data = buffer.flush()
    expect(data.web.rqt[100]).toEqual({ sum: 5, count: 1 })
    expect(data.web.cpu).toBeUndefined()
  })

  test("repopulate rejects non rqt strategy", () => {
    freezeTime(100)
    buffer.repopulate("web", "cpu", { 100: { sum: 1, count: 1 } })
    expect(Object.keys(buffer.flush())).toHaveLength(0)
  })

  test("non rqt latest wins bare scalar", () => {
    freezeTime(100)
    buffer.sample("worker", "jql", 42)
    buffer.sample("worker", "jql", 7)
    buffer.sample("web", "cpu", 10.0)
    buffer.sample("web", "cpu", 37.5)
    const data = buffer.flush()
    expect(data.worker.jql[100]).toBe(7)
    expect(data.web.cpu[100]).toBe(37.5)
  })

  test("sample rqt groups by timestamp", () => {
    freezeTime(100)
    buffer.sample("web", "rqt", 12)
    freezeTime(101)
    buffer.sample("web", "rqt", 8)
    const data = buffer.flush()
    expect(data.web.rqt[100]).toEqual({ sum: 12, count: 1 })
    expect(data.web.rqt[101]).toEqual({ sum: 8, count: 1 })
  })

  test("flush returns and resets", () => {
    freezeTime(100)
    buffer.sample("web", "rqt", 5)
    buffer.sample("worker", "jql", 10)
    const data = buffer.flush()
    expect(data.web.rqt[100]).toEqual({ sum: 5, count: 1 })
    expect(data.worker.jql[100]).toBe(10)
    expect(Object.keys(buffer.flush())).toHaveLength(0)
  })

  test("absorb adds request queue time to what the buffer holds and sets other values", () => {
    freezeTime(100)
    buffer.sample("web", "rqt", 10)
    buffer.sample("worker", "jqs", 1)

    buffer.absorb({
      web: { rqt: { 100: { sum: 20, count: 2 } } },
      worker: { jqs: { 100: 5, 99: 4 } },
    })

    expect(buffer.flush()).toEqual({
      web: { rqt: { 100: { sum: 30, count: 3 } } },
      worker: { jqs: { 99: 4, 100: 5 } },
    })
  })

  test("a request calls the hook, and another sample or a value that is not taken does not", () => {
    const hook = jest.fn()
    buffer.onRequest = hook

    buffer.sample("web", "rqt", 10)
    buffer.sample("web", "rqt", NaN)
    buffer.sample("worker", "jqs", 5)
    buffer.absorb({ worker: { jqs: { 100: 5 } } })

    expect(hook).toHaveBeenCalledTimes(1)
  })

  test("the second of the last request is kept, whatever else is sampled or taken out", () => {
    expect(buffer.requestSecond).toBeNull()

    freezeTime(100)
    buffer.sample("web", "rqt", 10)
    freezeTime(103)
    buffer.sample("web", "rqt", NaN)
    buffer.sample("worker", "jqs", 5)
    buffer.absorb({ web: { rqt: { 102: { sum: 1, count: 1 } } } })
    buffer.flush()

    expect(buffer.requestSecond).toBe(100)
  })

  test("multi strategy under one name", () => {
    freezeTime(100)
    buffer.sample("web", "rqt", 12)
    buffer.sample("web", "cpu", 37.5)
    const data = buffer.flush()
    expect(data.web.rqt[100]).toEqual({ sum: 12, count: 1 })
    expect(data.web.cpu[100]).toBe(37.5)
  })

  test("repopulate rqt within ttl", () => {
    freezeTime(100)
    buffer.repopulate("web", "rqt", {
      90: { sum: 5, count: 1 },
      30: { sum: 10, count: 1 },
    })
    const data = buffer.flush()
    expect(data.web.rqt[90]).toEqual({ sum: 5, count: 1 })
    expect(data.web.rqt[30]).toBeUndefined()
  })

  test("repopulate merges sum and count with later samples", () => {
    freezeTime(100)
    buffer.repopulate("web", "rqt", { 100: { sum: 10, count: 1 } })
    buffer.sample("web", "rqt", 15)
    buffer.sample("web", "rqt", 15)
    expect(buffer.flush().web.rqt[100]).toEqual({ sum: 40, count: 3 })
  })

  test("repopulate clamps to sample count limit", () => {
    freezeTime(100)
    const limit = MetricsBuffer.SAMPLE_COUNT_LIMIT
    buffer.repopulate("web", "rqt", {
      100: { sum: limit * 10, count: limit },
    })
    buffer.repopulate("web", "rqt", {
      100: { sum: limit * 20, count: limit },
    })
    const bucket = buffer.flush().web.rqt[100]
    expect(bucket.count).toBe(limit)
    expect(bucket.sum).toBe(limit * 15)
  })

  test("repopulate rqt keeps the second exactly at the ttl boundary", () => {
    freezeTime(100)
    buffer.repopulate("web", "rqt", { 40: { sum: 5, count: 1 } })
    expect(buffer.flush().web.rqt).toEqual({ 40: { sum: 5, count: 1 } })
  })

  test("custom ttl is honored by repopulate", () => {
    const custom = new MetricsBuffer(10)
    freezeTime(100)
    custom.repopulate("web", "rqt", {
      95: { sum: 1, count: 1 },
      80: { sum: 2, count: 1 },
    })
    const data = custom.flush()
    expect(data.web.rqt[95]).toEqual({ sum: 1, count: 1 })
    expect(data.web.rqt[80]).toBeUndefined()
  })

  test("a repopulate of seconds that are all too old keeps none", () => {
    freezeTime(100)
    buffer.repopulate("web", "rqt", { 39: { sum: 5, count: 1 } })
    expect(buffer.flush()).toEqual({})
  })

  test("repopulate skips buckets with non-positive count and leaves no empty series", () => {
    freezeTime(100)
    buffer.repopulate("web", "rqt", {
      99: { sum: 5, count: -1 },
      100: { sum: 0, count: 0 },
    })
    expect(buffer.flush()).toEqual({})

    buffer.repopulate("web", "rqt", {
      97: { sum: 4, count: 1 },
      98: { sum: 0, count: 0 },
      99: { sum: 5, count: -1 },
      100: { sum: 10, count: 2 },
    })
    expect(buffer.flush().web.rqt).toEqual({
      97: { sum: 4, count: 1 },
      100: { sum: 10, count: 2 },
    })
  })

  test("repopulate prunes expired seconds once the series exceeds the prune threshold", () => {
    for (let second = 1; second <= 65; second++) {
      freezeTime(second)
      buffer.sample("web", "rqt", 1)
    }

    freezeTime(200)
    buffer.repopulate("web", "rqt", { 200: { sum: 5, count: 1 } })
    expect(Object.keys(buffer.flush().web.rqt)).toEqual(["200"])
  })

  test("handles prototype property names without polluting Object.prototype", () => {
    freezeTime(100)
    for (const name of ["__proto__", "constructor", "toString"]) {
      buffer.sample(name, "rqt", 10)
      buffer.sample(name, "jqs", 4)
      buffer.repopulate(name, "rqt", { 100: { sum: 20, count: 2 } })
    }
    buffer.absorb(
      JSON.parse(
        '{"__proto__":{"jqs":{"99":7}},"constructor":{"rqt":{"100":{"sum":5,"count":1}}}}',
      ),
    )

    const data = buffer.flush()
    expect(Object.getPrototypeOf(data)).toBeNull()
    expect(Object.prototype.rqt).toBeUndefined()
    expect(Object.prototype.jqs).toBeUndefined()
    expect(data["__proto__"].rqt[100]).toEqual({ sum: 30, count: 3 })
    expect(data["__proto__"].jqs[99]).toBe(7)
    expect(data["__proto__"].jqs[100]).toBe(4)
    expect(data.constructor.rqt[100]).toEqual({ sum: 35, count: 4 })
    expect(data.toString.jqs[100]).toBe(4)
  })

  describe("a series that is sampled for longer than it is flushed", () => {
    function sampleAt(...seconds) {
      for (const second of seconds) {
        freezeTime(second)
        buffer.sample("web", "rqt", 1)
      }
    }

    function range(from, to) {
      return Array.from(
        { length: to - from + 1 },
        (_value, index) => from + index,
      )
    }

    test("keeps its old seconds while it holds 65 of them or fewer", () => {
      sampleAt(...range(1, 65), 200)

      expect(Object.keys(buffer.flush().web.rqt)).toHaveLength(66)
    })

    test("drops the seconds older than 60 seconds once it holds more than 65", () => {
      sampleAt(...range(1, 64), 141, 200, 201)

      expect(Object.keys(buffer.flush().web.rqt)).toEqual(["141", "200", "201"])
    })
  })
})
