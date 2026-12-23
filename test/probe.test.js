const { Probe } = require("../dist/probe")

describe("Probe", () => {
  test("start returns a probe", () => {
    const probe = Probe.start()
    expect(probe).toBeInstanceOf(Probe)
  })

  test("finish empty ops", () => {
    const probe = Probe.start()
    const payload = probe.finish()

    expect(typeof payload.wave_ms).toBe("number")
    expect(payload.wave_ms).toBeGreaterThanOrEqual(0)
    expect(payload.ops).toEqual([])
  })

  test("record builds op shape", () => {
    const probe = Probe.start()
    probe.record(
      {
        adapter: "bullmq",
        strategy: "jql",
        queues: ["default", "mailers"],
        options: { schema: "public" },
      },
      12.3456,
    )
    const payload = probe.finish()

    expect(payload.ops).toHaveLength(1)
    const op = payload.ops[0]
    expect(op.adapter).toBe("bullmq")
    expect(op.strategy).toBe("jql")
    expect(op.queues).toEqual(["default", "mailers"])
    expect(op.options).toEqual({ schema: "public" })
    expect(op.ms).toBe(12.346)
  })

  test("record normalizes missing and wrong type fields", () => {
    const probe = Probe.start()
    probe.record(
      {
        adapter: null,
        strategy: "jqs",
        queues: "default",
        options: ["x"],
      },
      1.0,
    )
    const op = probe.finish().ops[0]

    expect(op.adapter).toBeNull()
    expect(op.strategy).toBe("jqs")
    expect(op.queues).toEqual([])
    expect(op.options).toEqual({})
    expect(op.ms).toBe(1)
  })

  test("record normalizes blank adapter to null in trace and log", () => {
    const lines = []
    const now = jest.spyOn(performance, "now").mockReturnValue(1000)
    const probe = Probe.start()
    probe.record({ adapter: "", strategy: "jql", queues: ["default"] }, 2.5)
    now.mockReturnValue(1002.5)

    expect(probe.finish().ops[0].adapter).toBeNull()

    probe.logTo({ info: (line) => lines.push(line) })
    expect(lines[1]).toBe(
      "[HireFire] sample adapter=null strategy=jql queues=default ms=2.5",
    )
  })

  test("record null strategy is empty string", () => {
    const probe = Probe.start()
    probe.record({ adapter: "a", strategy: null }, 0.5)
    probe.record({ adapter: "a" }, 0.5)
    expect(probe.finish().ops[0].strategy).toBe("")
    expect(probe.finish().ops[1].strategy).toBe("")
  })

  test("record non hash entry coerces", () => {
    const probe = Probe.start()
    probe.record(null, 2.0)
    probe.record("bad", 3.0)
    probe.record([1], 4.0)
    const ops = probe.finish().ops

    expect(ops).toHaveLength(3)
    for (const op of ops) {
      expect(op.adapter).toBeNull()
      expect(op.strategy).toBe("")
      expect(op.queues).toEqual([])
      expect(op.options).toEqual({})
    }
    expect(ops[0].ms).toBe(2)
    expect(ops[1].ms).toBe(3)
    expect(ops[2].ms).toBe(4)
  })

  test("measure times function and records", async () => {
    const probe = Probe.start()
    let called = false
    const result = await probe.measure(
      { adapter: "a", strategy: "jql", queues: ["q"] },
      async () => {
        called = true
        await new Promise((r) => setTimeout(r, 15))
        return "ok"
      },
    )

    expect(called).toBe(true)
    expect(result).toBe("ok")
    const op = probe.finish().ops[0]
    expect(op.adapter).toBe("a")
    expect(op.strategy).toBe("jql")
    expect(op.queues).toEqual(["q"])
    expect(typeof op.ms).toBe("number")
    expect(op.ms).toBeGreaterThanOrEqual(5)
  })

  test("measures an operation and the wave to a thousandth of a millisecond", async () => {
    const now = jest.spyOn(performance, "now").mockReturnValue(1000)
    const probe = Probe.start()
    now.mockReturnValue(1002.5)
    await probe.measure({ strategy: "jql" }, async () => {
      now.mockReturnValue(1014.84567)
    })
    now.mockReturnValue(1020.00049)

    expect(probe.finish()).toEqual({
      wave_ms: 20,
      ops: [
        { adapter: null, strategy: "jql", queues: [], options: {}, ms: 12.346 },
      ],
    })
  })

  test("measure does not record when function raises", async () => {
    const probe = Probe.start()
    await expect(
      probe.measure({ strategy: "jql" }, async () => {
        throw new Error("boom")
      }),
    ).rejects.toThrow("boom")
    expect(probe.finish().ops).toEqual([])
  })

  test("measure keeps prior ops when later raises", async () => {
    const probe = Probe.start()
    await probe.measure({ strategy: "jql" }, async () => {})
    await expect(
      probe.measure({ strategy: "jqs" }, async () => {
        throw new Error("boom")
      }),
    ).rejects.toThrow("boom")
    const payload = probe.finish()
    expect(payload.ops).toHaveLength(1)
    expect(payload.ops[0].strategy).toBe("jql")
    expect(typeof payload.wave_ms).toBe("number")
  })

  test("finish wave_ms covers all ops", async () => {
    const probe = Probe.start()
    await probe.measure({ strategy: "jql" }, async () => {
      await new Promise((r) => setTimeout(r, 15))
    })
    await probe.measure({ strategy: "jqs" }, async () => {
      await new Promise((r) => setTimeout(r, 15))
    })
    const payload = probe.finish()
    const opsMs = payload.ops.reduce((sum, op) => sum + op.ms, 0)

    expect(payload.ops).toHaveLength(2)
    for (const op of payload.ops) {
      expect(payload.wave_ms).toBeGreaterThanOrEqual(op.ms)
    }
    expect(payload.wave_ms + 1).toBeGreaterThanOrEqual(opsMs)
    expect(payload.wave_ms).toBeGreaterThanOrEqual(10)
  })

  test("finish is stable when called twice", () => {
    const probe = Probe.start()
    probe.record({ strategy: "jql" }, 3.0)
    const first = probe.finish()
    const second = probe.finish()

    expect(first).toBe(second)
    expect(first.wave_ms).toBe(second.wave_ms)
  })

  test("finish ops isolated from later record", async () => {
    const probe = Probe.start()
    probe.record({ strategy: "jql" }, 1.0)
    const first = probe.finish()
    const firstWaveMs = first.wave_ms
    const firstOps = first.ops

    await new Promise((r) => setTimeout(r, 15))
    probe.record({ strategy: "jqs" }, 2.0)
    const second = probe.finish()

    expect(firstOps).toHaveLength(1)
    expect(firstOps[0].strategy).toBe("jql")
    expect(first.wave_ms).toBe(firstWaveMs)
    expect(second.ops).toHaveLength(2)
    expect(first).not.toBe(second)
    expect(second.wave_ms).toBeGreaterThanOrEqual(firstWaveMs)
  })

  test("log writes wave and per op lines", () => {
    const lines = []
    const logger = {
      info(msg) {
        lines.push(msg)
      },
    }
    const now = jest.spyOn(performance, "now").mockReturnValue(1000)
    const probe = Probe.start()
    probe.record(
      { adapter: "bullmq", strategy: "jql", queues: ["default", "mailer"] },
      4.5,
    )
    probe.record({ strategy: "jqs" }, 0)
    now.mockReturnValue(1007.25)
    probe.logTo(logger)

    expect(lines).toEqual([
      "[HireFire] sample_job_queues wave_ms=7.25 ops=2",
      '[HireFire] sample adapter="bullmq" strategy=jql queues=default,mailer ms=4.5',
      "[HireFire] sample adapter=null strategy=jqs queues= ms=0",
    ])
  })

  test("log writes an adapter, strategy, or queue name that would break the line as an escape", () => {
    const lines = []
    const probe = Probe.start()
    probe.record(
      {
        adapter: "bull\x85mq",
        strategy: "jq\ns\u{2028}",
        queues: ["default\r\ninjected", "mail\x85er"],
      },
      1,
    )
    probe.logTo({ info: (line) => lines.push(line) })

    expect(lines[1]).toBe(
      '[HireFire] sample adapter="bull\\x85mq" strategy=jq\\ns\\u2028 queues=default\\r\\ninjected,mail\\x85er ms=1',
    )
  })

  test("record and log ignore non-primitive queue names and strategy values without throwing", () => {
    const lines = []
    const probe = Probe.start()
    probe.record(
      {
        adapter: "bullmq",
        strategy: { toString: null },
        queues: [
          "default",
          { toString: null },
          Object.create(null),
          null,
          7,
          true,
        ],
      },
      1.5,
    )
    const op = probe.finish().ops[0]

    expect(op.strategy).toBe("")
    expect(op.queues).toEqual(["default", "7", "true"])

    probe.logTo({ info: (line) => lines.push(line) })
    expect(lines[1]).toBe(
      '[HireFire] sample adapter="bullmq" strategy= queues=default,7,true ms=1.5',
    )
  })

  test("record sanitizes non-finite numbers, non-JSON values, and preserves shared non-cyclic objects", () => {
    const shared = { k: 1 }
    const sparse = []
    sparse[1] = "two"
    const probe = Probe.start()
    probe.record(
      {
        adapter: "bullmq",
        strategy: "jql",
        queues: ["default"],
        options: {
          finite: 1.5,
          flag: true,
          nil: null,
          text: "public",
          inf: Infinity,
          ninf: -Infinity,
          nan: NaN,
          undef: undefined,
          big: 1n,
          fn: () => {},
          sym: Symbol("x"),
          nested: [1, NaN, { ok: "yes", bad: Infinity }],
          sparse,
          sharedA: shared,
          sharedB: shared,
        },
      },
      1.5,
    )

    const payload = probe.finish()
    expect(payload.ops[0].options).toEqual({
      finite: 1.5,
      flag: true,
      nil: null,
      text: "public",
      inf: null,
      ninf: null,
      nan: null,
      undef: null,
      big: null,
      fn: null,
      sym: null,
      nested: [1, null, { ok: "yes", bad: null }],
      sparse: [null, "two"],
      sharedA: { k: 1 },
      sharedB: { k: 1 },
    })
    expect(() => JSON.stringify(payload)).not.toThrow()
  })

  test("record caps options nesting depth and handles cyclic objects and arrays", () => {
    expect(Probe.MAX_DEPTH).toBe(16)

    const deep = {}
    let cursor = deep
    for (let i = 0; i < 30; i++) {
      cursor.nested = {}
      cursor = cursor.nested
    }

    let deepArray = 1
    for (let i = 0; i < 20; i++) deepArray = [deepArray]

    let atLimit = { leaf: "ok", deeper: { drop: true } }
    for (let i = 0; i < Probe.MAX_DEPTH - 2; i++) atLimit = { child: atLimit }

    const cyclic = { name: "loop" }
    cyclic.self = cyclic
    const cyclicArray = []
    cyclicArray.push(cyclicArray)

    const protoOptions = JSON.parse('{"__proto__":{"polluted":true}}')

    const probe = Probe.start()
    probe.record(
      {
        adapter: "bullmq",
        strategy: "jql",
        options: {
          nested: deep.nested,
          deepArray,
          atLimit,
          cyclicArray,
        },
      },
      1,
    )
    probe.record({ adapter: "bullmq", strategy: "jql", options: cyclic }, 1)
    probe.record(
      { adapter: "bullmq", strategy: "jql", options: protoOptions },
      1,
    )

    const payload = probe.finish()
    expect(() => JSON.stringify(payload)).not.toThrow()

    let node = payload.ops[0].options
    let depth = 0
    while (node && typeof node === "object" && "nested" in node) {
      depth += 1
      node = node.nested
    }
    expect(depth).toBe(Probe.MAX_DEPTH)
    expect(node).toBeNull()

    let arrNode = payload.ops[0].options.deepArray
    for (let i = 0; i < Probe.MAX_DEPTH - 1; i++) {
      expect(Array.isArray(arrNode)).toBe(true)
      arrNode = arrNode[0]
    }
    expect(arrNode).toBeNull()

    let leafNode = payload.ops[0].options.atLimit
    for (let i = 0; i < Probe.MAX_DEPTH - 2; i++) leafNode = leafNode.child
    expect(leafNode).toEqual({ leaf: "ok", deeper: null })

    expect(payload.ops[0].options.cyclicArray).toEqual([null])
    expect(payload.ops[1].options).toEqual({ name: "loop", self: null })
    expect(Object.hasOwn(payload.ops[2].options, "__proto__")).toBe(true)
    expect(payload.ops[2].options.polluted).toBeUndefined()
  })
})
