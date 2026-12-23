const { capture, freezeTime, silentLogger } = require("./support")
const http = require("http")
const nock = require("nock")
const Configuration = require("../dist/configuration")
const { Lease } = require("../dist/lease")
const { RequestError } = require("../dist/errors")

const BASE = "https://data.hirefire.io"
function configuration(logger = {}) {
  const config = new Configuration()
  config.token = "test-token-value"
  config.logger = { ...silentLogger(), ...logger }
  return config
}

function grant(
  headers = {
    "HireFire-Lease-Granted": "true",
    "HireFire-Sample-Frequency": "15",
  },
  body = "",
) {
  return nock(BASE).post("/metrics/lease").reply(200, body, headers)
}

function holdTrue() {
  return true
}

describe("Lease", () => {
  let lease

  beforeEach(() => {
    freezeTime(1000)
    lease = new Lease(configuration())
  })

  test("process id is stable uuid", () => {
    expect(lease.processId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    )
    expect(lease.processId).toBe(lease.processId)
  })

  async function requested(second) {
    freezeTime(second)
    const scope = grant()
    await lease.requestIfDue({ hold: holdTrue })
    const sent = scope.isDone()
    nock.cleanAll()
    return sent
  }

  async function sampled(second) {
    if (second !== undefined) freezeTime(second)
    let ran = false
    await lease.sampleIfDue(() => {
      ran = true
    })
    return ran
  }

  test("holds no grant, no plan, and no trace before its first request", () => {
    expect(lease.granted()).toBe(false)
    expect(lease.jobQueues).toEqual([])
    expect(lease.trace()).toBe(false)
  })

  test("granted after successful poll", async () => {
    grant()
    await lease.requestIfDue({ hold: holdTrue })
    expect(lease.granted()).toBe(true)
    expect(lease.jobQueues).toEqual([])
    expect(lease.trace()).toBe(false)
  })

  test("denied after poll", async () => {
    const scope = grant({
      "HireFire-Lease-Granted": "false",
      "HireFire-Sample-Frequency": "15",
    })
    expect(await lease.requestIfDue({ hold: holdTrue })).toBe("ok")
    expect(scope.isDone()).toBe(true)
    expect(lease.granted()).toBe(false)
  })

  test("updates sample frequency from response", async () => {
    grant({
      "HireFire-Lease-Granted": "false",
      "HireFire-Sample-Frequency": "30",
    })
    await lease.requestIfDue({ hold: holdTrue })
    expect(lease.sampleFrequency).toBe(30)
  })

  test("asks again after the ttl of the response, not before", async () => {
    grant({ "HireFire-Lease-Granted": "false", "HireFire-Lease-TTL": "30" })
    await lease.requestIfDue({ hold: holdTrue })

    expect(await requested(1029.999)).toBe(false)
    expect(await requested(1030)).toBe(true)
  })

  test("asks again 15 seconds after its first request when no ttl was sent", async () => {
    grant({ "HireFire-Lease-Granted": "false" })
    await lease.requestIfDue({ hold: holdTrue })

    expect(await requested(1014.999)).toBe(false)
    expect(await requested(1015)).toBe(true)
  })

  test("silently denied on unauthorized", async () => {
    const scope = nock(BASE).post("/metrics/lease").reply(401)
    expect(await lease.requestIfDue({ hold: holdTrue })).toBe("unauthorized")
    expect(scope.isDone()).toBe(true)
    expect(lease.granted()).toBe(false)
  })

  test("a denied lease has no plan and no trace, whatever its body says", async () => {
    const scope = grant(
      { "HireFire-Lease-Granted": "false" },
      JSON.stringify({
        trace: true,
        job_queues: [{ name: "worker", strategy: "jqs" }],
      }),
    )
    expect(await lease.requestIfDue({ hold: holdTrue })).toBe("ok")
    expect(scope.isDone()).toBe(true)

    expect(lease.jobQueues).toEqual([])
    expect(lease.trace()).toBe(false)
  })

  test("a plan entry that is not an object with a name and a strategy is skipped", async () => {
    grant(
      { "HireFire-Lease-Granted": "true" },
      JSON.stringify({
        job_queues: [
          null,
          7,
          "worker",
          ["worker", "jqs"],
          { name: { toString: null }, strategy: "jqs" },
          { name: "worker", strategy: { toString: null } },
          { name: {}, strategy: "jqs" },
          { name: "worker", strategy: "jqs" },
        ],
      }),
    )
    await lease.requestIfDue({ hold: holdTrue })

    expect(lease.jobQueues).toEqual([{ name: "worker", strategy: "jqs" }])
  })

  test("a grant with object name or strategy replaces a prior active grant without throwing", async () => {
    grant(
      { "HireFire-Lease-Granted": "true", "HireFire-Lease-TTL": "15" },
      JSON.stringify({
        job_queues: [{ name: "worker", strategy: "jqs" }],
      }),
    )
    await lease.requestIfDue({ hold: holdTrue })
    expect(lease.granted()).toBe(true)
    expect(lease.jobQueues).toEqual([{ name: "worker", strategy: "jqs" }])

    freezeTime(1015)
    grant(
      { "HireFire-Lease-Granted": "true", "HireFire-Lease-TTL": "15" },
      JSON.stringify({
        job_queues: [{ name: { toString: null }, strategy: "jqs" }],
      }),
    )
    await expect(
      lease.requestIfDue({ hold: (queues) => queues.length > 0 }),
    ).resolves.toBe("ok")
    expect(lease.granted()).toBe(false)
    expect(lease.jobQueues).toEqual([])
  })

  test("a name of 128 bytes is kept and one of 129 bytes is skipped", async () => {
    grant(
      { "HireFire-Lease-Granted": "true" },
      JSON.stringify({
        job_queues: [
          { name: "a".repeat(128), strategy: "jqs" },
          { name: "a".repeat(129), strategy: "jqs" },
          { name: "é".repeat(64), strategy: "jqs" },
          { name: "é".repeat(64) + "a", strategy: "jqs" },
        ],
      }),
    )
    await lease.requestIfDue({ hold: holdTrue })

    expect(lease.jobQueues.map((entry) => entry.name)).toEqual([
      "a".repeat(128),
      "é".repeat(64),
    ])
  })

  test("a plan entry keeps its fields, with its name, strategy, and adapter trimmed", async () => {
    grant(
      { "HireFire-Lease-Granted": "true" },
      JSON.stringify({
        job_queues: [
          {
            name: " worker ",
            strategy: " jqs ",
            adapter: " bullmq ",
            queues: ["default"],
          },
          { name: 7, strategy: "jql" },
        ],
      }),
    )
    await lease.requestIfDue({ hold: holdTrue })

    expect(lease.jobQueues).toEqual([
      {
        name: "worker",
        strategy: "jqs",
        adapter: "bullmq",
        queues: ["default"],
      },
      { name: "7", strategy: "jql" },
    ])
  })

  test("transport failure demotes and waits a full ttl", async () => {
    nock(BASE).post("/metrics/lease").replyWithError({ code: "ECONNREFUSED" })

    await expect(lease.requestIfDue({ hold: holdTrue })).rejects.toBeInstanceOf(
      RequestError,
    )
    expect(lease.granted()).toBe(false)

    expect(await requested(1014.999)).toBe(false)
    expect(await requested(1015)).toBe(true)
  })

  test("raises on server error", async () => {
    nock(BASE).post("/metrics/lease").reply(500)
    await expect(lease.requestIfDue({ hold: holdTrue })).rejects.toThrow(
      "Lease request failed",
    )
    expect(lease.granted()).toBe(false)
  })

  test("hold false drops grant without sampling", async () => {
    const body = JSON.stringify({
      version: 1,
      job_queues: [{ name: "default", strategy: "jqs", adapter: "bullmq" }],
    })
    grant(
      {
        "HireFire-Lease-Granted": "true",
        "HireFire-Sample-Frequency": "15",
        "HireFire-Lease-TTL": "30",
      },
      body,
    )
    const before = lease.processId
    await lease.requestIfDue({ hold: () => false })
    expect(lease.granted()).toBe(false)
    expect(lease.jobQueues).toEqual([])
    expect(lease.processId).not.toBe(before)

    expect(await requested(1089.999)).toBe(false)
    expect(await requested(1090)).toBe(true)
  })

  test("a process that dropped a grant asks again after the drop wait of 60 seconds", async () => {
    expect(Lease.DROP_WAIT).toBe(60)
    grant({ "HireFire-Lease-Granted": "true", "HireFire-Lease-TTL": "5" })
    await lease.requestIfDue({ hold: () => false })

    expect(await requested(1005)).toBe(false)
    expect(await requested(1059.999)).toBe(false)
    expect(await requested(1060)).toBe(true)
    expect(lease.granted()).toBe(true)
  })

  test("a grant the process can no longer sample is given up with its plan and its trace", async () => {
    const body = JSON.stringify({
      trace: true,
      job_queues: [{ name: "default", strategy: "jqs", adapter: "bullmq" }],
    })
    grant({ "HireFire-Lease-Granted": "true" }, body)
    await lease.requestIfDue({ hold: holdTrue })
    expect(lease.granted()).toBe(true)
    expect(lease.trace()).toBe(true)
    const before = lease.processId

    freezeTime(1015)
    grant({ "HireFire-Lease-Granted": "true" }, body)
    await lease.requestIfDue({ hold: () => false })

    expect(lease.granted()).toBe(false)
    expect(lease.jobQueues).toEqual([])
    expect(lease.trace()).toBe(false)
    expect(lease.processId).not.toBe(before)
  })

  test("a lower sample frequency pulls the next sample forward to exactly that many seconds", async () => {
    grant({
      "HireFire-Lease-Granted": "true",
      "HireFire-Sample-Frequency": "30",
    })
    await lease.requestIfDue({ hold: holdTrue })
    expect(await sampled()).toBe(true)

    freezeTime(1015)
    grant({
      "HireFire-Lease-Granted": "true",
      "HireFire-Sample-Frequency": "5",
    })
    await lease.requestIfDue({ hold: holdTrue })

    expect(lease.sampleFrequency).toBe(5)
    expect(await sampled(1019.999)).toBe(false)
    expect(await sampled(1020)).toBe(true)
  })

  test("a higher sample frequency does not push the next sample back", async () => {
    grant({
      "HireFire-Lease-Granted": "true",
      "HireFire-Sample-Frequency": "30",
    })
    await lease.requestIfDue({ hold: holdTrue })
    expect(await sampled()).toBe(true)

    freezeTime(1015)
    grant({
      "HireFire-Lease-Granted": "true",
      "HireFire-Sample-Frequency": "60",
    })
    await lease.requestIfDue({ hold: holdTrue })

    expect(await sampled(1029.999)).toBe(false)
    expect(await sampled(1030)).toBe(true)
  })

  test("demote clears the grant, keeps the identity, and makes the next request due", async () => {
    grant()
    await lease.requestIfDue({ hold: holdTrue })
    const id = lease.processId
    lease.demote()
    expect(lease.processId).toBe(id)
    expect(lease.granted()).toBe(false)
    expect(lease.jobQueues).toEqual([])

    grant()
    expect(await lease.requestIfDue({ hold: holdTrue })).toBe("ok")
    expect(lease.granted()).toBe(true)
  })

  test("a request distinguishes applied, unauthorized, and skipped", async () => {
    grant()
    expect(await lease.requestIfDue({ hold: holdTrue })).toBe("ok")
    expect(await lease.requestIfDue({ hold: holdTrue })).toBeNull()

    freezeTime(1015)
    grant({ "HireFire-Lease-Granted": "false" })
    expect(await lease.requestIfDue({ hold: holdTrue })).toBe("ok")

    freezeTime(1030)
    grant()
    expect(await lease.requestIfDue({ hold: () => false })).toBe("ok")

    freezeTime(1090)
    const scope = nock(BASE).post("/metrics/lease").reply(401)
    expect(await lease.requestIfDue({ hold: holdTrue })).toBe("unauthorized")
    expect(scope.isDone()).toBe(true)
  })

  describe("a plan that the client cannot read", () => {
    let lines

    beforeEach(() => {
      const config = configuration()
      lines = capture(config)
      lease = new Lease(config)
    })

    async function requestAt(seconds, body) {
      freezeTime(seconds)
      grant(
        { "HireFire-Lease-Granted": "true", "HireFire-Lease-TTL": "5" },
        body,
      )
      await lease.requestIfDue({ hold: holdTrue })
    }

    test.each([
      ["not-json", "was not valid JSON"],
      ["[]", "was not a JSON object"],
      ["null", "was not a JSON object"],
      ["7", "was not a JSON object"],
      ['{"job_queues":{}}', "job_queues was not an array"],
      ["{}", "job_queues was not an array"],
    ])(
      "the body %s is ignored with one line that says it %s",
      async (body, reason) => {
        await requestAt(1000, body)

        expect(lease.granted()).toBe(true)
        expect(lease.jobQueues).toEqual([])
        expect(lines).toEqual([
          ["error", `[HireFire] Lease grant body ${reason}. Plan ignored.`],
        ])
      },
    )

    test("is logged at once, then once a minute with a count, and a plan it can read is logged as the recovery", async () => {
      for (let second = 1000; second <= 1060; second += 5) {
        await requestAt(second, "not-json")
      }
      expect(lines).toEqual([
        [
          "error",
          "[HireFire] Lease grant body was not valid JSON. Plan ignored.",
        ],
        [
          "error",
          "[HireFire] Lease grant body was not valid JSON. Plan ignored. (13 failed attempts in a row)",
        ],
      ])

      await requestAt(1065, JSON.stringify({ job_queues: [] }))
      expect(lines[2]).toEqual([
        "info",
        "[HireFire] Lease plan recovered after 13 failed attempts.",
      ])

      await requestAt(1070, "not-json")
      expect(lines).toHaveLength(4)
    })

    test("an empty body ends a run of problems, and the body of a denied lease is not read", async () => {
      await requestAt(1000, "not-json")
      await requestAt(1005, "not-json")
      await requestAt(1010, "")
      expect(lines[1]).toEqual([
        "info",
        "[HireFire] Lease plan recovered after 2 failed attempts.",
      ])

      freezeTime(1015)
      grant({ "HireFire-Lease-Granted": "false" }, "not-json")
      await lease.requestIfDue({ hold: holdTrue })
      expect(lines).toHaveLength(2)
    })

    test("keeps the trace flag of a body whose plan it ignores", async () => {
      await requestAt(1000, '{"trace":true,"job_queues":"all"}')

      expect(lease.trace()).toBe(true)
      expect(lease.jobQueues).toEqual([])
    })
  })

  test("a grant after a time without one samples at once", async () => {
    grant({
      "HireFire-Lease-Granted": "true",
      "HireFire-Sample-Frequency": "30",
    })
    await lease.requestIfDue({ hold: holdTrue })
    expect(await sampled()).toBe(true)
    expect(await sampled(1010)).toBe(false)

    lease.demote()
    grant({
      "HireFire-Lease-Granted": "true",
      "HireFire-Sample-Frequency": "30",
    })
    await lease.requestIfDue({ hold: holdTrue })

    expect(await sampled()).toBe(true)
  })

  test("a renewed grant keeps its sample window", async () => {
    grant({
      "HireFire-Lease-Granted": "true",
      "HireFire-Sample-Frequency": "30",
    })
    await lease.requestIfDue({ hold: holdTrue })
    expect(await sampled()).toBe(true)

    freezeTime(1015)
    grant({
      "HireFire-Lease-Granted": "true",
      "HireFire-Sample-Frequency": "30",
    })
    await lease.requestIfDue({ hold: holdTrue })

    expect(await sampled()).toBe(false)
    expect(await sampled(1030)).toBe(true)
  })

  test("parses hyphenated job queue name", async () => {
    grant(
      { "HireFire-Lease-Granted": "true" },
      JSON.stringify({
        version: 1,
        job_queues: [{ name: "worker-latency", strategy: "jql" }],
      }),
    )
    await lease.requestIfDue({ hold: holdTrue })
    expect(lease.granted()).toBe(true)
    expect(lease.jobQueues).toHaveLength(1)
    expect(lease.jobQueues[0].name).toBe("worker-latency")
  })

  test("parses grant trace true", async () => {
    grant(
      { "HireFire-Lease-Granted": "true" },
      JSON.stringify({
        version: 1,
        trace: true,
        job_queues: [{ name: "worker", strategy: "jql" }],
      }),
    )
    await lease.requestIfDue({ hold: holdTrue })
    expect(lease.granted()).toBe(true)
    expect(lease.trace()).toBe(true)
  })

  test("trace false for string or missing", async () => {
    grant(
      { "HireFire-Lease-Granted": "true" },
      JSON.stringify({
        version: 1,
        trace: "true",
        job_queues: [],
      }),
    )
    await lease.requestIfDue({ hold: holdTrue })
    expect(lease.granted()).toBe(true)
    expect(lease.trace()).toBe(false)
  })

  test("accepts a plan of max job queues with three queues each", async () => {
    expect(Lease.MAX_JOB_QUEUES).toBe(256)
    const config = configuration()
    const lines = capture(config)
    lease = new Lease(config)
    const entries = Array.from({ length: Lease.MAX_JOB_QUEUES }, (_, i) => ({
      name: `background_worker_${i}`,
      strategy: "jqs",
      adapter: "bullmq",
      queues: [`critical_${i}`, `default_${i}`, `low_priority_${i}`],
      options: { skip_working: true },
    }))
    const body = JSON.stringify({ version: 1, job_queues: entries })
    expect(Buffer.byteLength(body)).toBeGreaterThan(32768)
    grant(
      {
        "HireFire-Lease-Granted": "true",
        "HireFire-Sample-Frequency": "15",
      },
      body,
    )
    await lease.requestIfDue({ hold: holdTrue })
    expect(lease.jobQueues).toEqual(entries)
    expect(lines.filter(([level]) => level === "error")).toEqual([])
  })

  test("json null adapter is strategy only", async () => {
    grant(
      {
        "HireFire-Lease-Granted": "true",
        "HireFire-Sample-Frequency": "15",
      },
      JSON.stringify({
        version: 1,
        job_queues: [
          {
            name: "worker",
            strategy: "jql",
            adapter: null,
            queues: ["default"],
          },
        ],
      }),
    )
    await lease.requestIfDue({ hold: holdTrue })
    expect(lease.jobQueues.length).toBe(1)
    expect(lease.jobQueues[0].adapter).toBe("")
  })

  test.each([
    [[], "[]"],
    [["bullmq"], '["bullmq"]'],
    [{}, "{}"],
    [7, "7"],
    [0, "0"],
    [true, "true"],
    [false, "false"],
  ])(
    "an adapter of %j that is not a string is read as the unknown adapter %j",
    async (adapter, text) => {
      grant(
        { "HireFire-Lease-Granted": "true" },
        JSON.stringify({
          version: 1,
          job_queues: [{ name: "worker", strategy: "jqs", adapter }],
        }),
      )

      await lease.requestIfDue({ hold: holdTrue })

      expect(lease.jobQueues).toEqual([
        { name: "worker", strategy: "jqs", adapter: text },
      ])
    },
  )

  describe("a plan with more entries than the limit, or with invalid ones", () => {
    let lines

    beforeEach(() => {
      const config = configuration()
      lines = capture(config)
      lease = new Lease(config)
    })

    async function request(valid, invalid) {
      const entries = [
        ...Array.from({ length: invalid }, () => ({
          name: "",
          strategy: "jqs",
        })),
        ...Array.from({ length: valid }, (_, index) => ({
          name: `worker-${index}`,
          strategy: "jqs",
        })),
      ]
      grant(
        { "HireFire-Lease-Granted": "true" },
        JSON.stringify({ job_queues: entries }),
      )
      await lease.requestIfDue({ hold: holdTrue })
      return lines
        .filter(([level]) => level === "error")
        .map(([, message]) => message)
    }

    test("says that it cut the plan, and counts no valid entry as invalid", async () => {
      expect(await request(300, 0)).toEqual([
        "[HireFire] Lease plan truncated to 256 job queue entries.",
      ])
      expect(lease.jobQueues).toHaveLength(256)
      expect(lease.jobQueues[0].name).toBe("worker-0")
      expect(lease.jobQueues[255].name).toBe("worker-255")
    })

    test("names the invalid entries beside the cut", async () => {
      expect(await request(257, 3)).toEqual([
        "[HireFire] Lease plan truncated to 256 job queue entries (3 invalid also skipped).",
      ])
      expect(lease.jobQueues).toHaveLength(256)
    })

    test("names one invalid entry beside the cut", async () => {
      expect(await request(257, 1)).toEqual([
        "[HireFire] Lease plan truncated to 256 job queue entries (1 invalid also skipped).",
      ])
    })

    test("cuts nothing when the valid entries fit, however many were sent", async () => {
      expect(await request(250, 10)).toEqual([
        "[HireFire] Lease plan skipped 10 invalid job queue entries.",
      ])
      expect(lease.jobQueues).toHaveLength(250)
    })

    test("says nothing about a plan of exactly the limit", async () => {
      expect(await request(256, 0)).toEqual([])
      expect(lease.jobQueues).toHaveLength(256)
    })

    test("names one invalid entry in the singular", async () => {
      expect(await request(1, 1)).toEqual([
        "[HireFire] Lease plan skipped 1 invalid job queue entry.",
      ])
    })
  })

  test("sample if due yields when granted and due", async () => {
    grant()
    await lease.requestIfDue({ hold: holdTrue })

    expect(await sampled()).toBe(true)
  })

  test("sample if due skips when not granted", async () => {
    grant({
      "HireFire-Lease-Granted": "false",
      "HireFire-Sample-Frequency": "15",
    })
    await lease.requestIfDue({ hold: holdTrue })

    expect(await sampled()).toBe(false)
  })

  test("sample if due skips when not yet due", async () => {
    grant()
    await lease.requestIfDue({ hold: holdTrue })
    expect(await sampled()).toBe(true)
    expect(await sampled()).toBe(false)
  })

  test("failed sample consumes its window", async () => {
    grant()
    await lease.requestIfDue({ hold: holdTrue })

    await expect(
      lease.sampleIfDue(() => {
        throw new Error("boom")
      }),
    ).rejects.toThrow("boom")

    expect(await sampled()).toBe(false)
  })

  test("retains sample frequency when the header is absent", async () => {
    grant({
      "HireFire-Lease-Granted": "true",
      "HireFire-Sample-Frequency": "30",
    })
    await lease.requestIfDue({ hold: holdTrue })
    expect(lease.sampleFrequency).toBe(30)

    freezeTime(1015)
    grant({ "HireFire-Lease-Granted": "true" })
    await lease.requestIfDue({ hold: holdTrue })
    expect(lease.sampleFrequency).toBe(30)
  })

  test("grants only on a literal true", async () => {
    const scope = grant({
      "HireFire-Lease-Granted": "1",
      "HireFire-Sample-Frequency": "15",
    })
    expect(await lease.requestIfDue({ hold: holdTrue })).toBe("ok")
    expect(scope.isDone()).toBe(true)
    expect(lease.granted()).toBe(false)
  })

  test.each(["0", "soon", "15abc", "1.5", "-5", "", "0x10", "1e2"])(
    "ignores a sample frequency of %j",
    async (value) => {
      grant({
        "HireFire-Lease-Granted": "true",
        "HireFire-Sample-Frequency": value,
      })
      await lease.requestIfDue({ hold: holdTrue })
      expect(lease.sampleFrequency).toBe(15)
    },
  )

  test("reads a sample frequency with spaces around it", async () => {
    grant({
      "HireFire-Lease-Granted": "true",
      "HireFire-Sample-Frequency": " 20 ",
    })
    await lease.requestIfDue({ hold: holdTrue })
    expect(lease.sampleFrequency).toBe(20)
  })

  test("takes the lowest sample frequency as it is", async () => {
    grant({
      "HireFire-Lease-Granted": "true",
      "HireFire-Sample-Frequency": "1",
    })
    await lease.requestIfDue({ hold: holdTrue })
    expect(lease.sampleFrequency).toBe(1)
  })

  test("clamps an over large sample frequency to the ceiling", async () => {
    grant({
      "HireFire-Lease-Granted": "true",
      "HireFire-Sample-Frequency": "99999",
    })
    await lease.requestIfDue({ hold: holdTrue })
    expect(lease.sampleFrequency).toBe(3600)
  })

  test.each(["0", "abc", "15abc", "1.5", "-5"])(
    "ignores a ttl of %j",
    async (value) => {
      grant({ "HireFire-Lease-Granted": "true", "HireFire-Lease-TTL": value })
      await lease.requestIfDue({ hold: holdTrue })
      freezeTime(1014)
      await lease.requestIfDue({ hold: holdTrue })
      expect(nock.pendingMocks()).toEqual([])
      grant()
      freezeTime(1015)
      await lease.requestIfDue({ hold: holdTrue })
      expect(nock.isDone()).toBe(true)
    },
  )

  test("raises a ttl below the floor to the floor", async () => {
    grant({ "HireFire-Lease-Granted": "true", "HireFire-Lease-TTL": "1" })
    await lease.requestIfDue({ hold: holdTrue })
    grant()
    freezeTime(1004)
    await lease.requestIfDue({ hold: holdTrue })
    expect(nock.isDone()).toBe(false)
    freezeTime(1005)
    await lease.requestIfDue({ hold: holdTrue })
    expect(nock.isDone()).toBe(true)
  })

  test("clamps an over large ttl to the ceiling", async () => {
    grant({
      "HireFire-Lease-Granted": "true",
      "HireFire-Lease-TTL": "99999",
    })
    await lease.requestIfDue({ hold: holdTrue })

    expect(await requested(4599.999)).toBe(false)
    expect(await requested(4600)).toBe(true)
  })

  test("close ends the connections of its client", async () => {
    const destroy = jest.spyOn(http.Agent.prototype, "destroy")
    grant()
    await lease.requestIfDue({ hold: holdTrue })
    expect(destroy).not.toHaveBeenCalled()

    await lease.close()

    expect(destroy).toHaveBeenCalledTimes(1)
  })

  test("unauthorized ignores frequency and ttl headers", async () => {
    nock(BASE).post("/metrics/lease").reply(401, "", {
      "HireFire-Sample-Frequency": "99",
      "HireFire-Lease-TTL": "99",
    })

    await lease.requestIfDue({ hold: holdTrue })
    expect(lease.granted()).toBe(false)
    expect(lease.sampleFrequency).toBe(15)
    expect(await requested(1014.999)).toBe(false)
    expect(await requested(1015)).toBe(true)
  })

  test("unauthorized clears prior job queues", async () => {
    grant(
      {
        "HireFire-Lease-Granted": "true",
        "HireFire-Sample-Frequency": "15",
      },
      JSON.stringify({
        version: 1,
        job_queues: [{ name: "worker", strategy: "jqs" }],
      }),
    )
    nock(BASE).post("/metrics/lease").reply(401)

    await lease.requestIfDue({ hold: holdTrue })
    expect(lease.granted()).toBe(true)
    expect(lease.jobQueues.length).toBe(1)

    freezeTime(1015)
    await lease.requestIfDue({ hold: holdTrue })
    expect(lease.granted()).toBe(false)
    expect(lease.jobQueues).toEqual([])
  })

  test("deny after grant clears job queues plan", async () => {
    grant(
      {
        "HireFire-Lease-Granted": "true",
        "HireFire-Sample-Frequency": "15",
      },
      JSON.stringify({
        version: 1,
        job_queues: [
          {
            name: "worker",
            strategy: "jqs",
            adapter: "bullmq",
            queues: [],
            options: {},
          },
        ],
      }),
    )
    nock(BASE).post("/metrics/lease").reply(200, "", {
      "HireFire-Lease-Granted": "false",
      "HireFire-Sample-Frequency": "15",
    })

    await lease.requestIfDue({ hold: holdTrue })
    expect(lease.granted()).toBe(true)
    expect(lease.jobQueues.length).toBe(1)

    freezeTime(1015)
    await lease.requestIfDue({ hold: holdTrue })
    expect(lease.granted()).toBe(false)
    expect(lease.jobQueues).toEqual([])
  })

  test("transport failure clears prior job queues", async () => {
    grant(
      {
        "HireFire-Lease-Granted": "true",
        "HireFire-Sample-Frequency": "15",
      },
      JSON.stringify({
        version: 1,
        job_queues: [{ name: "default", strategy: "jqs", adapter: "bullmq" }],
      }),
    )
    await lease.requestIfDue({ hold: holdTrue })
    expect(lease.jobQueues.length).toBe(1)

    nock(BASE).post("/metrics/lease").replyWithError({ code: "ECONNRESET" })
    freezeTime(1015)
    await expect(lease.requestIfDue({ hold: holdTrue })).rejects.toBeInstanceOf(
      RequestError,
    )
    expect(lease.granted()).toBe(false)
    expect(lease.jobQueues).toEqual([])
  })

  test("hold receives parsed job queues", async () => {
    const body = JSON.stringify({
      version: 1,
      job_queues: [{ name: "q", strategy: "jqs" }],
    })
    grant(
      {
        "HireFire-Lease-Granted": "true",
        "HireFire-Sample-Frequency": "15",
      },
      body,
    )
    let seen
    await lease.requestIfDue({
      hold: (queues) => {
        seen = queues
        return true
      },
    })
    expect(seen[0].name).toBe("q")
  })
})
