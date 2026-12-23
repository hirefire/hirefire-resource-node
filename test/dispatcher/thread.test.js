const cluster = require("cluster")
const fs = require("fs")
const os = require("os")
const path = require("path")
const worker_threads = require("worker_threads")
const { MessageChannel } = worker_threads
const {
  local,
  capture,
  freezeDate,
  freezeTime,
  fromClient,
  until,
  wait,
  withEnv,
} = require("../support")
const HireFire = require("../../dist")
const { Client } = require("../../dist/client")
const { Host } = require("../../dist/host")
const { Thread } = require("../../dist/dispatcher/thread")
const { Sender } = require("../../dist/dispatcher/sender")
const { Context } = require("../../dist/dispatcher/thread/context")
const { serve } = require("../../dist/dispatcher/thread/worker")
const { VERSION } = require("../../dist/version")

const DIST = path.join(__dirname, "..", "..", "dist")
const WORKER = path.join(DIST, "dispatcher", "thread", "worker.js")

const RQT = "rqt"

function block(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

async function ingest(status = 200) {
  const requests = []
  const server = await local((request, response) => {
    let body = ""
    request.setEncoding("utf8")
    request.on("data", (chunk) => (body += chunk))
    request.on("end", () => {
      if (fromClient(request) && request.url === "/metrics/ingest") {
        requests.push({ at: Date.now(), headers: request.headers, body })
      }
      response.writeHead(request.url === "/metrics/ingest" ? status : 200)
      response.end()
    })
  })
  process.env.HIREFIRE_DATA_URL = `http://127.0.0.1:${server.address().port}`
  return requests
}

const SERVER = `
  const http = require("http")
  const { parentPort } = require("worker_threads")
  const server = http.createServer((request, response) => {
    let body = ""
    request.setEncoding("utf8")
    request.on("data", (chunk) => (body += chunk))
    request.on("end", () => {
      if (
        /^Bearer /.test(request.headers.authorization || "") &&
        request.url === "/metrics/ingest"
      ) {
        parentPort.postMessage({ at: Date.now(), headers: request.headers, body })
      }
      response.end()
    })
  })
  server.listen(0, "127.0.0.1", () => parentPort.postMessage(server.address().port))
`

const servers = new Set()

async function ingestBeside() {
  const requests = []
  const worker = new worker_threads.Worker(SERVER, { eval: true })
  servers.add(worker)
  const port = await new Promise((resolve) => worker.once("message", resolve))
  worker.on("message", (request) => requests.push(request))
  process.env.HIREFIRE_DATA_URL = `http://127.0.0.1:${port}`
  return requests
}

function entries(request) {
  return JSON.parse(request.body)
}

function metrics(request, name) {
  return entries(request).find((entry) => entry.name === name)?.metrics
}

function rqtSeconds(request) {
  return Object.keys(metrics(request, "web")?.[RQT] ?? {}).map(Number)
}

function second() {
  return Math.floor(Date.now() / 1000)
}

function fakeWorker({ answers = false, refuses = () => false } = {}) {
  const handlers = {}
  const worker = {
    posted: [],
    refs: 0,
    unrefs: 0,
    terminated: 0,
    on(event, handler) {
      handlers[event] = handler
    },
    ref() {
      worker.refs += 1
    },
    unref() {
      worker.unrefs += 1
    },
    postMessage(message) {
      if (refuses(message)) throw new Error("cannot be cloned")
      worker.posted.push(message)
      if (answers && message.type === "stop") {
        Promise.resolve().then(() => handlers.message({ type: "stopped" }))
      }
    },
    terminate() {
      worker.terminated += 1
      return Promise.resolve()
    },
    emit(event, value) {
      handlers[event]?.(value)
    },
  }
  return worker
}

function threadOn(worker, failed = () => {}, tracing = () => false, hold) {
  return hold === undefined
    ? new Thread(HireFire.configuration, tracing, failed, worker)
    : new Thread(HireFire.configuration, tracing, failed, worker, hold)
}

describe("Thread", () => {
  beforeEach(() => {
    process.env.HIREFIRE_TOKEN = "thread-token"
    Thread.ENABLED = true
  })

  afterEach(async () => {
    Thread.ENABLED = false
    for (const worker of servers) await worker.terminate()
    servers.clear()
  })

  function start() {
    const dispatcher = HireFire.configuration.dispatcher
    dispatcher.start()
    return dispatcher
  }

  describe("in a thread", () => {
    test("sends request queue time and CPU while the event loop is blocked", async () => {
      process.env.DYNO = "web.1"
      const requests = await ingestBeside()
      start()
      await until(() => requests.length > 0)

      HireFire.configuration.buffer.sample("web", RQT, 2500)
      const from = Date.now()
      block(3000)
      const to = Date.now()

      const arrived = () =>
        requests.filter((request) => request.at >= from && request.at < to)
      await until(
        () =>
          arrived().length >= 2 &&
          arrived().some((request) => metrics(request, "web")?.cpu) &&
          arrived().some((request) => request.body.includes("2500")),
      )
      const during = arrived()
      expect(during.length).toBeGreaterThanOrEqual(2)
      expect(during.some((request) => metrics(request, "web")?.cpu)).toBe(true)
      expect(during.some((request) => request.body.includes("2500"))).toBe(true)
    }, 15_000)

    test("claims the empty seconds of a block only after the event loop is free again", async () => {
      process.env.DYNO = "web.1"
      const requests = await ingestBeside()
      start()
      await until(() => requests.length > 0)

      const from = Date.now()
      block(3500)
      const to = Date.now()

      const expectedSeconds = []
      for (
        let sec = Math.floor(from / 1000) + 1;
        sec < Math.floor(to / 1000);
        sec++
      ) {
        expectedSeconds.push(sec)
      }
      await until(() => {
        const claimed = new Set(requests.flatMap(rqtSeconds))
        return (
          requests.filter((request) => request.at >= from && request.at < to)
            .length >= 2 && expectedSeconds.every((sec) => claimed.has(sec))
        )
      })

      const during = requests.filter(
        (request) => request.at >= from && request.at < to,
      )
      expect(during.length).toBeGreaterThanOrEqual(2)
      for (const request of during) {
        for (const second of rqtSeconds(request)) {
          expect(second).toBeLessThanOrEqual(Math.floor(from / 1000))
        }
      }
      const claimed = new Set(requests.flatMap(rqtSeconds))
      for (const second of expectedSeconds) {
        expect(claimed.has(second)).toBe(true)
      }
    }, 15_000)

    test("logs a failed dispatch through the logger of the app", async () => {
      process.env.DYNO = "web.1"
      await ingest(500)
      const lines = capture()
      start()

      await until(() =>
        lines.some(([, message]) => message.includes("Dispatch error")),
      )
      expect(lines).toContainEqual([
        "error",
        "[HireFire] Dispatch error: RequestError: Ingest request failed with 500 status.",
      ])
    }, 15_000)

    test("a web process that has served no request sends from its thread only after its first second", async () => {
      process.env.DYNO = "web.1"
      const requests = await ingest()
      const started = Date.now()
      start()

      await until(() => requests.length > 0)
      expect(requests[0].at - started).toBeGreaterThanOrEqual(950)
    }, 15_000)

    test("a web process that forks in its first second ends its thread before it sends", async () => {
      process.env.DYNO = "web.1"
      const requests = await ingest()
      start()

      await wait(300)
      cluster.emit("fork", {})
      await wait(1500)
      expect(requests).toEqual([])
      expect(HireFire.configuration.dispatcher.running()).toBe(false)
    }, 15_000)

    test("a stop with a flush sends what the buffer holds", async () => {
      const requests = await ingest()
      const dispatcher = start()
      HireFire.configuration.buffer.sample("worker", "jqs", 4321)

      expect(await dispatcher.stop()).toBe(true)
      expect(requests.some((request) => request.body.includes("4321"))).toBe(
        true,
      )
    }, 15_000)

    test("a stop without a flush returns at once, and nothing is sent after it", async () => {
      process.env.DYNO = "web.1"
      const requests = await ingest()
      const dispatcher = start()
      await until(() => requests.length > 0)

      const started = performance.now()
      expect(await dispatcher.stop({ flush: false })).toBe(true)
      expect(performance.now() - started).toBeLessThan(100)
      await wait(100)
      const sent = requests.length
      await wait(1500)
      expect(requests.length).toBe(sent)
    }, 15_000)
  })

  describe("on the main side", () => {
    let thread

    beforeEach(() => {
      process.env.DYNO = "web.1"
    })

    afterEach(async () => {
      await thread?.close()
      thread = null
      jest.useRealTimers()
    })

    test("hands the buffer over at once and does not keep the process alive", () => {
      const worker = fakeWorker()
      thread = threadOn(worker)

      expect(worker.unrefs).toBe(1)
      expect(worker.posted).toEqual([expect.objectContaining({ type: "tick" })])
    })

    test("defers the initial tick when holding the first pass", () => {
      const worker = fakeWorker()
      thread = threadOn(worker, undefined, undefined, 1)

      expect(worker.unrefs).toBe(1)
      expect(worker.posted).toEqual([])

      thread.report()
      expect(worker.posted).toEqual([expect.objectContaining({ type: "tick" })])
    })

    test("does not emit identity or CPU warnings during boot while holding the first pass, and stays silent on handover", async () => {
      const scenarios = [
        () => {
          process.env.DYNO = "web.1"
          process.env.HIREFIRE_SERVICE_NAME = "other"
        },
        () => {
          process.env.DYNO = "web.1"
          process.env.HIREFIRE_SERVICE_NAME = "x".repeat(129)
        },
        () => {
          delete process.env.DYNO
          delete process.env.HIREFIRE_SERVICE_NAME
          jest.spyOn(Host, "mayHandOver").mockReturnValue(true)
        },
      ]

      for (const setup of scenarios) {
        jest.restoreAllMocks()
        await HireFire.reset()
        process.env.HIREFIRE_TOKEN = "thread-token"
        setup()
        const worker = fakeWorker()
        jest.spyOn(worker_threads, "Worker").mockImplementation(() => worker)
        const lines = capture()

        HireFire.boot()

        expect(worker.posted).toEqual([])
        expect(lines).toEqual([["info", "[HireFire] Starting dispatcher."]])

        await HireFire.configuration.dispatcher.stop({ flush: false })

        expect(worker.posted).toEqual([])
        expect(worker.terminated).toBe(1)
        expect(lines).toEqual([
          ["info", "[HireFire] Starting dispatcher."],
          ["info", "[HireFire] Dispatcher stopped."],
        ])
      }
    })

    test("emits deferred identity warnings only after the hold elapses, after Starting dispatcher", async () => {
      jest.useFakeTimers()
      process.env.DYNO = "web.1"
      process.env.HIREFIRE_SERVICE_NAME = "other"
      const worker = fakeWorker()
      jest.spyOn(worker_threads, "Worker").mockImplementation(() => worker)
      const lines = capture()

      HireFire.boot()

      expect(worker.posted).toEqual([])
      expect(lines).toEqual([["info", "[HireFire] Starting dispatcher."]])

      await jest.advanceTimersByTimeAsync(999)
      expect(worker.posted).toEqual([])
      expect(lines).toEqual([["info", "[HireFire] Starting dispatcher."]])

      await jest.advanceTimersByTimeAsync(1)
      expect(worker.posted).toHaveLength(1)
      expect(lines).toEqual([
        ["info", "[HireFire] Starting dispatcher."],
        [
          "warn",
          expect.stringContaining("HIREFIRE_SERVICE_NAME (other) does not"),
        ],
      ])
    })

    test("stop with flush during the hold still ticks and stops cleanly", async () => {
      process.env.DYNO = "web.1"
      const worker = fakeWorker({ answers: true })
      jest.spyOn(worker_threads, "Worker").mockImplementation(() => worker)

      HireFire.boot()
      expect(worker.posted).toEqual([])

      expect(
        await HireFire.configuration.dispatcher.stop({ flush: true }),
      ).toBe(true)
      expect(worker.posted.map((message) => message.type)).toEqual([
        "tick",
        "stop",
      ])
      expect(worker.terminated).toBe(1)
    })

    test("hands over a sample at once, and the next ones once 100 ms have passed", () => {
      const sec = freezeDate()
      const now = jest.spyOn(performance, "now").mockReturnValue(1000)
      const buffer = HireFire.configuration.buffer
      const worker = fakeWorker()
      thread = threadOn(worker)

      buffer.sample("web", RQT, 10)
      now.mockReturnValue(1099.9)
      buffer.sample("web", RQT, 20)
      expect(worker.posted).toHaveLength(2)
      expect(worker.posted[1].data.web[RQT]).toEqual({
        [sec]: { sum: 10, count: 1 },
      })

      now.mockReturnValue(1100)
      buffer.sample("web", RQT, 30)
      expect(worker.posted).toHaveLength(3)
      expect(worker.posted[2].data.web[RQT]).toEqual({
        [sec]: { sum: 50, count: 2 },
      })
    })

    test("hands over a request at once right after a job queue sample", () => {
      const sec = freezeDate()
      const buffer = HireFire.configuration.buffer
      const worker = fakeWorker()
      thread = threadOn(worker)

      buffer.sample("worker", "jqs", 5)
      buffer.sample("web", RQT, 12_000)

      expect(worker.posted.slice(1).map((message) => message.data)).toEqual([
        {
          worker: { jqs: { [sec]: 5 } },
          web: { [RQT]: { [sec]: { sum: 12_000, count: 1 } } },
        },
      ])
    })

    test("a late pass names no new second after a request, and the next request or pass on time does", () => {
      const buffer = HireFire.configuration.buffer
      const worker = fakeWorker()
      freezeTime(1000)
      thread = threadOn(worker)

      buffer.sample("web", RQT, 1)
      freezeTime(1004)
      thread.report(true)
      buffer.sample("web", RQT, 4000)
      freezeTime(1008)
      thread.report(true)
      freezeTime(1009)
      thread.report()
      freezeTime(1013)
      thread.report(true)

      expect(worker.posted.map((message) => message.state.second)).toEqual([
        1000, 1000, 1000, 1004, 1004, 1009, 1013,
      ])
    })

    test("a trace names no new second", () => {
      const worker = fakeWorker()
      freezeTime(1000)
      thread = threadOn(worker)

      freezeTime(1004)
      thread.trace({ duration: 3 })

      expect(worker.posted.at(-1).state.second).toBe(1000)
    })

    test("tells its thread whether the process measures request queue time", () => {
      process.env.DYNO = "web.1"
      const web = fakeWorker()
      thread = threadOn(web)
      expect(web.posted[0].state.liveness).toBe("web")

      process.env.DYNO = "worker.1"
      const worker = fakeWorker()
      threadOn(worker)._release()
      expect(worker.posted[0].state.liveness).toBeNull()
    })

    test("hands over a trace and then the buffer", () => {
      const worker = fakeWorker()
      thread = threadOn(worker)
      const trace = { duration: 3 }

      thread.trace(trace)

      expect(worker.posted.slice(1)).toEqual([
        { type: "trace", trace },
        expect.objectContaining({ type: "tick" }),
      ])
    })

    test("hands over what the buffer holds on a report and on a flush", () => {
      const sec = freezeDate()
      const buffer = HireFire.configuration.buffer
      const worker = fakeWorker()
      thread = threadOn(worker)

      buffer.sample("worker", "jqs", 2)
      thread.report()
      buffer.sample("worker", "jqs", 3)
      thread.flush()

      expect(worker.posted.slice(1).map((message) => message.data)).toEqual([
        { worker: { jqs: { [sec]: 2 } } },
        { worker: { jqs: { [sec]: 3 } } },
      ])
    })

    test("a stop that its thread answers hands over the last samples and ends at once", async () => {
      jest.useFakeTimers()
      const lines = capture()
      const buffer = HireFire.configuration.buffer
      const worker = fakeWorker({ answers: true })
      thread = threadOn(worker)
      buffer.sample("worker", "jqs", 1)
      buffer.sample("worker", "jqs", 2)

      await thread.finish(5)

      expect(worker.posted.slice(-2)).toEqual([
        expect.objectContaining({
          type: "tick",
          data: { worker: { jqs: { [second()]: 2 } } },
        }),
        { type: "stop", seconds: 5 },
      ])
      expect(worker.refs).toBe(1)
      expect(worker.terminated).toBe(1)
      jest.advanceTimersByTime(60_000)
      expect(lines).toEqual([])
      expect(worker.terminated).toBe(1)
    })

    test("a stop that its thread never answers ends after its seconds and six more, and says that the flush was skipped", async () => {
      jest.useFakeTimers()
      const lines = capture()
      const worker = fakeWorker()
      thread = threadOn(worker)
      let stopped = false

      thread.finish(5).then(() => (stopped = true))
      await jest.advanceTimersByTimeAsync(10_999)
      expect(stopped).toBe(false)
      await jest.advanceTimersByTimeAsync(1)

      expect(stopped).toBe(true)
      expect(worker.terminated).toBe(1)
      expect(lines).toEqual([
        [
          "warn",
          "[HireFire] The dispatch loop did not stop within 5 seconds. The final flush is skipped.",
        ],
      ])
    })

    test("passes on the lines of its thread and the warning about a plain http data URL", () => {
      const lines = capture()
      const worker = fakeWorker()
      thread = threadOn(worker)

      worker.emit("message", {
        type: "log",
        level: "warn",
        message: "[HireFire] A line of the thread.",
      })
      worker.emit("message", { type: "plain_http", host: "example.com" })

      expect(lines).toEqual([
        ["warn", "[HireFire] A line of the thread."],
        [
          "warn",
          "[HireFire] HIREFIRE_DATA_URL uses http, so the HireFire token is sent to example.com in clear text. Use an https URL.",
        ],
      ])
    })

    test("a thread that is gone hands nothing over and leaves the samples to the event loop", async () => {
      const sec = freezeDate()
      const buffer = HireFire.configuration.buffer
      const worker = fakeWorker()
      thread = threadOn(worker)
      const closed = thread.close()
      await closed

      buffer.sample("worker", "jqs", 7)
      thread.tick()
      thread.trace({ duration: 1 })
      thread.report()
      thread.flush()

      expect(thread.finish(5)).toBe(closed)
      expect(worker.posted).toHaveLength(1)
      expect(buffer.flush()).toEqual({ worker: { jqs: { [sec]: 7 } } })
    })

    test("a thread that ends leaves the hook of a newer thread on the buffer", async () => {
      const buffer = HireFire.configuration.buffer
      const old = threadOn(fakeWorker())
      thread = threadOn(fakeWorker())
      const hook = buffer.onRequest

      await old.close()

      expect(buffer.onRequest).toBe(hook)
      await thread.close()
      expect(buffer.onRequest).toBeNull()
    })

    test("close is idempotent and swallows termination rejections", async () => {
      const worker = fakeWorker()
      worker.terminate = jest.fn(() => Promise.reject(new Error("gone")))
      thread = threadOn(worker)

      await expect(
        Promise.all([thread.close(), thread.close()]),
      ).resolves.toEqual([undefined, undefined])
      expect(worker.terminate).toHaveBeenCalledTimes(1)
    })

    test("finish waits for worker termination before resolving on stop and on timeout", async () => {
      jest.useFakeTimers()
      let finishTerminate
      const worker = fakeWorker({ answers: true })
      worker.terminate = jest.fn(
        () =>
          new Promise((resolve) => {
            finishTerminate = resolve
          }),
      )
      thread = threadOn(worker)

      let resolved = false
      const stopping = thread.finish(5).then(() => {
        resolved = true
      })
      await jest.advanceTimersByTimeAsync(0)
      expect(worker.terminate).toHaveBeenCalledTimes(1)
      expect(resolved).toBe(false)

      finishTerminate()
      await stopping
      expect(resolved).toBe(true)

      let timeoutTerminate
      const hung = fakeWorker()
      hung.terminate = jest.fn(
        () =>
          new Promise((resolve) => {
            timeoutTerminate = resolve
          }),
      )
      thread = threadOn(hung)
      let timedOut = false
      const waiting = thread.finish(5).then(() => {
        timedOut = true
      })
      await jest.advanceTimersByTimeAsync(11_000)
      expect(hung.terminate).toHaveBeenCalledTimes(1)
      expect(timedOut).toBe(false)

      timeoutTerminate()
      await waiting
      expect(timedOut).toBe(true)
    })

    test("finish waits for worker termination when already gone or failing during final tick or stop", async () => {
      async function assertWaitsForTermination(prepare) {
        let resolveTerminate
        const worker = fakeWorker()
        worker.terminate = jest.fn(() => {
          worker.terminated += 1
          return new Promise((resolve) => {
            resolveTerminate = resolve
          })
        })
        thread = threadOn(worker)
        prepare(worker)

        let settled = false
        try {
          const finishing = Promise.resolve(thread.finish(5)).then(() => {
            settled = true
          })
          await Promise.resolve()
          await Promise.resolve()

          expect(worker.terminated).toBe(1)
          expect(settled).toBe(false)

          resolveTerminate()
          await finishing
          expect(settled).toBe(true)
        } finally {
          resolveTerminate?.()
        }
      }

      await assertWaitsForTermination((worker) => {
        worker.emit("exit", 1)
      })

      await assertWaitsForTermination((worker) => {
        worker.postMessage = (message) => {
          if (message.type === "tick") throw new Error("tick refused")
        }
      })

      await assertWaitsForTermination((worker) => {
        const post = worker.postMessage
        worker.postMessage = (message) => {
          if (message.type === "stop") throw new Error("stop refused")
          return post(message)
        }
      })
    })

    test("messages that arrive after the thread is gone are ignored", async () => {
      const lines = capture()
      const warn = jest.spyOn(
        HireFire.configuration,
        "_warnPlainHttpDataUrlOnce",
      )
      const worker = fakeWorker()
      thread = threadOn(worker)
      await thread.close()

      worker.emit("message", {
        type: "log",
        level: "error",
        message: "[HireFire] late",
      })
      worker.emit("message", { type: "plain_http", host: "example.com" })
      worker.emit("message", { type: "stopped" })

      expect(lines).toEqual([])
      expect(warn).not.toHaveBeenCalled()
    })
  })

  describe("falling back to the event loop", () => {
    beforeEach(() => {
      process.env.HIREFIRE_VERBOSE = "1"
    })

    test("when the file of its thread is not found", async () => {
      jest.spyOn(Thread, "file").mockReturnValue(null)
      const requests = await ingest()
      const lines = capture()
      start()
      HireFire.configuration.buffer.sample("worker", "jqs", 77)

      await until(() => requests.some((r) => r.body.includes("77")))
      expect(lines).toContainEqual([
        "info",
        "[HireFire] Dispatching from the event loop: the file of its thread was not found.",
      ])
    }, 15_000)

    test("when HIREFIRE_DISPATCH_THREAD turns its thread off, without starting one", async () => {
      process.env.HIREFIRE_DISPATCH_THREAD = "false"
      const Worker = jest.spyOn(worker_threads, "Worker")
      const requests = await ingest()
      const lines = capture()
      start()
      HireFire.configuration.buffer.sample("worker", "jqs", 78)

      await until(() => requests.some((r) => r.body.includes("78")))
      expect(Worker).not.toHaveBeenCalled()
      expect(lines).toContainEqual([
        "info",
        "[HireFire] Dispatching from the event loop: its thread is turned off.",
      ])
    }, 15_000)

    test("when config.dispatchThread turns its thread off, over a variable that leaves it on", async () => {
      process.env.HIREFIRE_DISPATCH_THREAD = "true"
      const Worker = jest.spyOn(worker_threads, "Worker")
      const requests = await ingest()
      HireFire.configure((config) => {
        config.dispatchThread = false
      })
      HireFire.configuration.buffer.sample("worker", "jqs", 79)

      await until(() => requests.some((r) => r.body.includes("79")))
      expect(Worker).not.toHaveBeenCalled()
    }, 15_000)

    test("when its thread does not start", async () => {
      jest.spyOn(worker_threads, "Worker").mockImplementation(() => {
        throw new Error("no threads")
      })
      const requests = await ingest()
      const lines = capture()
      start()
      HireFire.configuration.buffer.sample("worker", "jqs", 78)

      await until(() => requests.some((r) => r.body.includes("78")))
      expect(lines).toContainEqual([
        "info",
        "[HireFire] Dispatching from the event loop: its thread did not start (Error: no threads).",
      ])
    }, 15_000)

    test("takes the answer to a post that came while the event loop was blocked, and no lease", async () => {
      jest.replaceProperty(Client, "TIMEOUT", 0.2)
      await ingestBeside()
      process.env.HIREFIRE_TOKEN = "test-token-value"
      const client = new Client(HireFire.configuration)
      const answeredInABlock = async (request) => {
        await client.submitSamples("[]")
        const answer = request()
        await new Promise(process.nextTick)
        block(400)
        return answer
      }

      const post = await answeredInABlock(() => client.submitSamples("[]"))
      expect(post.status).toBe(200)
      await expect(
        answeredInABlock(() => client.requestLease("id")),
      ).rejects.toThrow("timed out")
      await client.close()
    })

    test("when its thread fails", async () => {
      jest
        .spyOn(Thread, "file")
        .mockReturnValue(
          path.join(__dirname, "..", "fixtures", "thread", "throws.js"),
        )
      const requests = await ingest()
      const lines = capture()
      start()

      await until(() =>
        lines.some(([, message]) => message.includes("its thread failed")),
      )
      HireFire.configuration.buffer.sample("worker", "jqs", 79)
      await until(() => requests.some((r) => r.body.includes("79")))
      expect(lines).toContainEqual([
        "info",
        "[HireFire] Dispatching from a thread of its own.",
      ])
      expect(lines).toContainEqual([
        "info",
        "[HireFire] Dispatching from the event loop: its thread failed (Error: broken at load).",
      ])
    }, 15_000)

    test("when a message cannot be posted, keeping what it carried", () => {
      const sec = freezeDate()
      process.env.DYNO = "web.1"
      const buffer = HireFire.configuration.buffer
      let failed = 0
      const worker = fakeWorker({ refuses: (message) => message.data?.worker })
      const thread = threadOn(worker, () => failed++)

      buffer.sample("worker", "jqs", 5)
      thread.tick()

      expect(failed).toBe(1)
      expect(worker.terminated).toBe(1)
      expect(buffer.onRequest).toBeNull()
      expect(buffer.flush().worker.jqs).toEqual({ [sec]: 5 })
      thread.tick()
      expect(failed).toBe(1)
    })

    test("when a trace cannot be posted", () => {
      process.env.DYNO = "web.1"
      let failed = 0
      const worker = fakeWorker({
        refuses: (message) => message.type === "trace",
      })
      const thread = threadOn(worker, () => failed++)

      thread.trace({ duration: 1 })

      expect(failed).toBe(1)
    })

    test("finish returns immediately and flushes via fallback sender when stop cannot be posted", async () => {
      process.env.DYNO = "web.1"
      const requests = await ingest()
      const lines = capture()
      const worker = fakeWorker({
        refuses: (message) => message.type === "stop",
      })
      jest.spyOn(worker_threads, "Worker").mockImplementation(() => worker)
      const finish = jest.spyOn(Thread.prototype, "finish")

      HireFire.configuration.dispatcher.start()
      expect(worker.terminated).toBe(0)

      const started = performance.now()
      await HireFire.configuration.dispatcher.stop({ flush: true })
      const elapsed = performance.now() - started

      expect(finish).toHaveBeenCalledTimes(1)
      expect(worker.refs).toBe(1)
      expect(worker.terminated).toBe(1)
      expect(elapsed).toBeLessThan(1000)
      expect(
        lines.some(([, msg]) => msg.includes("final flush is skipped")),
      ).toBe(false)
      expect(requests).toHaveLength(1)
      expect(metrics(requests[0], "web")?.rqt).toBeDefined()
    })

    test("finish returns immediately and flushes buffered metrics via fallback sender when its final tick cannot be posted", async () => {
      process.env.DYNO = "web.1"
      const requests = await ingest()
      const lines = capture()
      let refuseTick = false
      const worker = fakeWorker({
        refuses: (message) => refuseTick && message.type === "tick",
      })
      jest.spyOn(worker_threads, "Worker").mockImplementation(() => worker)
      jest.replaceProperty(Thread, "SHIP_INTERVAL", 60_000)
      const finish = jest.spyOn(Thread.prototype, "finish")

      HireFire.configuration.dispatcher.start()
      HireFire.configuration.buffer.sample("worker", "jqs", 1)
      HireFire.configuration.buffer.sample("worker", "jqs", 7)
      expect(worker.terminated).toBe(0)

      refuseTick = true
      const started = performance.now()
      await HireFire.configuration.dispatcher.stop({ flush: true })
      const elapsed = performance.now() - started

      expect(finish).toHaveBeenCalledTimes(1)
      expect(worker.refs).toBe(0)
      expect(worker.terminated).toBe(1)
      expect(elapsed).toBeLessThan(1000)
      expect(
        lines.some(([, msg]) => msg.includes("final flush is skipped")),
      ).toBe(false)
      expect(requests).toHaveLength(1)
      expect(Object.values(metrics(requests[0], "worker").jqs)).toEqual([7])
    })

    test("stop without flush detaches buffer.onRequest immediately", async () => {
      process.env.DYNO = "web.1"
      const worker = fakeWorker()
      jest.spyOn(worker_threads, "Worker").mockImplementation(() => worker)

      HireFire.configuration.dispatcher.start()
      expect(HireFire.configuration.buffer.onRequest).not.toBeNull()

      await HireFire.configuration.dispatcher.stop({ flush: false })

      expect(HireFire.configuration.buffer.onRequest).toBeNull()
      expect(worker.terminated).toBe(1)

      HireFire.configuration.buffer.sample("worker", "jqs", 9)
      const flushed = HireFire.configuration.buffer.flush()
      expect(Object.values(flushed.worker.jqs)).toEqual([9])
    })

    test("when its thread exits, with the exit code", () => {
      process.env.DYNO = "web.1"
      const lines = capture()
      let failed = 0
      const worker = fakeWorker()
      threadOn(worker, () => failed++)

      worker.emit("exit", 3)

      expect(failed).toBe(1)
      expect(worker.terminated).toBe(1)
      expect(lines).toEqual([
        [
          "info",
          "[HireFire] Dispatching from the event loop: its thread failed (it exited with code 3).",
        ],
      ])
    })

    test("once when its thread fails and then exits", () => {
      process.env.DYNO = "web.1"
      const lines = capture()
      let failed = 0
      const worker = fakeWorker()
      threadOn(worker, () => failed++)

      worker.emit("error", new Error("broken"))
      worker.emit("exit", 1)

      expect(failed).toBe(1)
      expect(worker.terminated).toBe(1)
      expect(lines).toEqual([
        [
          "info",
          "[HireFire] Dispatching from the event loop: its thread failed (Error: broken).",
        ],
      ])
    })

    test("when what it hands over cannot be read", () => {
      process.env.DYNO = "web.1"
      jest
        .spyOn(HireFire.configuration, "activeCpuSources")
        .mockImplementation(() => {
          throw new Error("no CPU")
        })
      const lines = capture()
      let failed = 0
      const worker = fakeWorker()
      threadOn(worker, () => failed++)

      expect(failed).toBe(1)
      expect(worker.posted).toEqual([])
      expect(lines).toEqual([
        [
          "info",
          "[HireFire] Dispatching from the event loop: its thread failed (Error: no CPU).",
        ],
      ])
    })

    test("when the first tick fails at start, Session keeps the fallback sender active", async () => {
      process.env.DYNO = "worker.1"
      const requests = await ingest()
      const worker = fakeWorker({ refuses: () => true })
      jest.spyOn(worker_threads, "Worker").mockImplementation(() => worker)

      const dispatcher = start()
      expect(dispatcher._session._sender).toBeInstanceOf(Sender)
      expect(worker.terminated).toBe(1)

      HireFire.configuration.buffer.sample("worker", "jqs", 88)
      await until(() => requests.some((r) => r.body.includes("88")))
    }, 15_000)

    test.each([
      ["error", new Error("worker crashed")],
      ["exit", 1],
    ])(
      "when the worker emits %s mid-finish, finish settles once terminated and flushes via fallback",
      async (event, detail) => {
        process.env.DYNO = "web.1"
        const requests = await ingest()
        const lines = capture()
        let resolveTerminate
        const worker = fakeWorker()
        worker.terminate = jest.fn(() => {
          worker.terminated += 1
          return new Promise((resolve) => {
            resolveTerminate = resolve
          })
        })
        jest.spyOn(worker_threads, "Worker").mockImplementation(() => worker)

        const dispatcher = start()
        const thread = dispatcher._session._sender
        const stopPromise = dispatcher.stop({ flush: true })
        await until(() =>
          worker.posted.some((message) => message.type === "stop"),
        )

        HireFire.configuration.buffer.sample("worker", "jqs", 91)
        let settled = false
        stopPromise.then(() => {
          settled = true
        })

        worker.emit(event, detail)
        worker.emit("message", { type: "stopped" })
        worker.emit("exit", 1)
        await Promise.resolve()

        expect(worker.terminated).toBe(1)
        expect(thread._stopped).toBeNull()
        expect(settled).toBe(false)

        resolveTerminate()
        await stopPromise

        expect(settled).toBe(true)
        expect(worker.terminated).toBe(1)
        expect(
          lines.some(([, msg]) => msg.includes("final flush is skipped")),
        ).toBe(false)
        expect(requests.some((r) => r.body.includes("91"))).toBe(true)
      },
      15_000,
    )

    test("without a word unless verbose logging is on", () => {
      delete process.env.HIREFIRE_VERBOSE
      jest.spyOn(Thread, "file").mockReturnValue(null)
      const lines = capture()

      expect(
        Thread.start(
          HireFire.configuration,
          () => false,
          () => {},
        ),
      ).toBeNull()
      expect(lines).toEqual([])
    })
  })

  describe("starting", () => {
    function startWith(Worker, hold) {
      jest.spyOn(worker_threads, "Worker").mockImplementation(Worker)
      return Thread.start(
        HireFire.configuration,
        () => false,
        () => {},
        hold,
      )
    }

    test("runs its file under a name of its own, without the preloads of the app, and quietly", async () => {
      process.env.DYNO = "web.1"
      await withEnv({ NODE_OPTIONS: "--require ./preload.js" }, async () => {
        const lines = capture()
        const started = []

        const thread = startWith((file, options) => {
          started.push({ file, options })
          return fakeWorker()
        })
        try {
          expect(started).toEqual([
            {
              file: WORKER,
              options: expect.objectContaining({
                execArgv: [],
                name: "hirefire-resource",
                workerData: { version: VERSION, hold: 0 },
              }),
            },
          ])
          expect(started[0].options.env.NODE_OPTIONS).toBeUndefined()
          expect(started[0].options.env.DYNO).toBe("web.1")
          expect(lines).toEqual([])
        } finally {
          await thread.close()
        }
      })
    })

    test("tells its thread how many seconds to hold its first pass", async () => {
      const started = []

      const thread = startWith((file, options) => {
        started.push(options.workerData)
        return fakeWorker()
      }, 1)

      expect(started).toEqual([{ version: VERSION, hold: 1 }])
      await thread.close()
    })

    test("gives no thread when it is turned off, when its file is missing, or when it does not start", () => {
      Thread.ENABLED = false
      expect(startWith(() => fakeWorker())).toBeNull()

      Thread.ENABLED = true
      HireFire.configuration.dispatchThread = false
      expect(startWith(() => fakeWorker())).toBeNull()
      HireFire.configuration.dispatchThread = null

      jest.spyOn(Thread, "file").mockReturnValueOnce(null)
      expect(startWith(() => fakeWorker())).toBeNull()

      expect(
        startWith(() => {
          throw new Error("no threads")
        }),
      ).toBeNull()
    })
  })

  describe("the file of the thread", () => {
    let root

    function fileWithoutAPackage() {
      let file
      jest.isolateModules(() => {
        jest.doMock("module", () => ({
          ...jest.requireActual("module"),
          createRequire: () => ({
            resolve() {
              throw Object.assign(new Error("Cannot find module"), {
                code: "MODULE_NOT_FOUND",
              })
            },
          }),
        }))
        file = require("../../dist/dispatcher/thread").Thread.file()
      })
      jest.dontMock("module")
      return file
    }

    function threadFromEsModule() {
      const directory = path.join(DIST, "dispatcher")
      const source = fs.readFileSync(path.join(directory, "thread.js"), "utf8")
      const mod = { exports: {} }
      new Function("exports", "require", "module", source)(
        mod.exports,
        (name) =>
          require(name.startsWith(".") ? path.join(directory, name) : name),
        mod,
      )
      return mod.exports.Thread
    }

    test("is the one beside the client", () => {
      expect(fileWithoutAPackage()).toBe(WORKER)
    })

    describe("when the one beside the client is gone", () => {
      beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), "hirefire-thread-"))
        const existsSync = fs.existsSync
        jest
          .spyOn(fs, "existsSync")
          .mockImplementation((file) =>
            file.startsWith(DIST) ? false : existsSync(file),
          )
        jest.spyOn(process, "cwd").mockReturnValue(root)
      })

      afterEach(() => {
        fs.rmSync(root, { recursive: true, force: true })
      })

      function install(version) {
        const dir = path.join(root, "node_modules", "hirefire-resource")
        fs.mkdirSync(path.join(dir, "dist", "dispatcher", "thread"), {
          recursive: true,
        })
        fs.writeFileSync(
          path.join(dir, "package.json"),
          JSON.stringify({
            name: "hirefire-resource",
            version,
            exports: { "./package.json": "./package.json" },
          }),
        )
        const file = path.join(dir, "dist", "dispatcher", "thread", "worker.js")
        fs.writeFileSync(file, "")
        return fs.realpathSync(file)
      }

      test("is found in the package of the working directory", () => {
        const file = install(VERSION)

        expect(fs.realpathSync(Thread.file())).toBe(file)
      })

      test("is found there without a dirname too, as in a bundle that is one ES module", () => {
        const file = install(VERSION)

        expect(fs.realpathSync(threadFromEsModule().file())).toBe(file)
      })

      test("is not taken from a package of another version", () => {
        install("0.0.1")

        expect(Thread.file()).toBeNull()
      })

      test("is not found without the package", () => {
        expect(fileWithoutAPackage()).toBeNull()
      })
    })
  })

  describe("the entry of the thread", () => {
    let port
    let stopped = false

    afterEach(async () => {
      if (!port) return
      try {
        if (!stopped) {
          port.postMessage({ type: "stop", seconds: 1 })
          await until(() => stopped, { timeout: 2000 })
        }
      } finally {
        port.close()
        port = null
        stopped = false
      }
    })

    function open(options) {
      const channel = new MessageChannel()
      serve(channel.port2, options)
      port = channel.port1
      stopped = false
      const received = []
      port.on("message", (message) => {
        if (message.type === "stopped") stopped = true
        received.push(message)
      })
      return received
    }

    function state(fields = {}) {
      return {
        second: second(),
        token: "entry-token",
        liveness: null,
        cpu: [],
        tracing: false,
        dataUrl: process.env.HIREFIRE_DATA_URL,
        verbose: undefined,
        ...fields,
      }
    }

    test("sends what a tick carries and answers a stop at once", async () => {
      const requests = await ingest()
      const received = open()
      const now = second()
      port.postMessage({
        type: "tick",
        data: { worker: { jqs: { [now]: 42 } } },
        state: state(),
      })

      await until(() => requests.length > 0)
      expect(entries(requests[0])).toEqual([
        { name: "worker", metrics: { jqs: { [now]: 42 } } },
      ])
      expect(requests[0].headers.authorization).toBe("Bearer entry-token")

      port.postMessage({ type: "stop", seconds: 5 })
      await until(
        () => received.some((message) => message.type === "stopped"),
        { timeout: 1000 },
      )
      expect(received).toEqual([{ type: "stopped" }])
    }, 15_000)

    test("holds its first pass for the seconds that it is given", async () => {
      const requests = await ingest()
      open({ hold: 1 })
      const started = Date.now()
      port.postMessage({
        type: "tick",
        data: { worker: { jqs: { [Math.floor(started / 1000)]: 42 } } },
        state: state(),
      })

      await until(() => requests.length > 0)
      expect(requests[0].at - started).toBeGreaterThanOrEqual(950)
    }, 15_000)

    test("does not hold a second time when the first tick arrives after the hold has elapsed", async () => {
      const requests = await ingest()
      open({ hold: 0.25 })
      await wait(300)
      const sentAt = Date.now()
      port.postMessage({
        type: "tick",
        data: { worker: { jqs: { [Math.floor(sentAt / 1000)]: 42 } } },
        state: state(),
      })

      await until(() => requests.length > 0)
      expect(requests[0].at - sentAt).toBeLessThan(150)
    }, 15_000)

    test("sends its first pass at once without a hold", async () => {
      const requests = await ingest()
      open()
      const started = Date.now()
      port.postMessage({
        type: "tick",
        data: { worker: { jqs: { [Math.floor(started / 1000)]: 42 } } },
        state: state(),
      })

      await until(() => requests.length > 0)
      expect(requests[0].at - started).toBeLessThan(1000)
    }, 15_000)

    test("claims the empty seconds of the web process up to the second of the tick", async () => {
      const requests = await ingest()
      open()
      const now = second() - 1
      port.postMessage({
        type: "tick",
        data: {},
        state: state({ second: now, liveness: "web" }),
      })

      await until(() => requests.length > 0)
      expect(rqtSeconds(requests[0])).toEqual([now])
    }, 15_000)

    test("attaches the trace only while the lease allows it", async () => {
      const requests = await ingest()
      open()
      const trace = { duration: 3 }
      port.postMessage({ type: "trace", trace })
      port.postMessage({
        type: "tick",
        data: { worker: { jqs: { [second()]: 1 } } },
        state: state({ tracing: false }),
      })

      await until(() => requests.length === 1)
      expect(entries(requests[0])[0].sample_trace).toBeUndefined()

      port.postMessage({ type: "trace", trace })
      port.postMessage({
        type: "tick",
        data: { worker: { jqs: { [second()]: 2 } } },
        state: state({ tracing: true }),
      })

      await until(() => requests.length === 2)
      expect(entries(requests[1])[0].sample_trace).toEqual({ duration: 3 })
    }, 15_000)

    test("asks the app to warn about a plain http data URL, and passes on the failure", async () => {
      const received = open()
      port.postMessage({
        type: "tick",
        data: { worker: { jqs: { [second()]: 1 } } },
        state: state({ dataUrl: "http://example.com" }),
      })

      await until(() => received.some((message) => message.type === "log"))
      expect(received).toContainEqual({
        type: "plain_http",
        host: "example.com",
      })
      expect(received.find((message) => message.type === "log")).toEqual(
        expect.objectContaining({ level: "error" }),
      )
    }, 15_000)

    test("skips the final flush of a stop that its loop does not finish in time, says so, and answers", async () => {
      let arrived = 0
      const server = await local((request) => {
        if (fromClient(request)) arrived++
      })
      process.env.HIREFIRE_DATA_URL = `http://127.0.0.1:${
        server.address().port
      }`
      const received = open()
      port.postMessage({
        type: "tick",
        data: { worker: { jqs: { [second()]: 1 } } },
        state: state(),
      })
      await until(() => arrived === 1)

      port.postMessage({ type: "stop", seconds: 0.2 })

      await until(
        () => received.some((message) => message.type === "stopped"),
        { timeout: 2000 },
      )
      expect(received).toContainEqual({
        type: "log",
        level: "warn",
        message:
          "[HireFire] The dispatch loop did not stop within 0.2 seconds. The final flush is skipped.",
      })
      expect(arrived).toBe(1)
    }, 15_000)

    test("does not serve a thread that another version of the client started", async () => {
      const worker = new worker_threads.Worker(WORKER, {
        workerData: { version: "0.0.1" },
      })
      servers.add(worker)
      worker.postMessage({ type: "stop", seconds: 1 })
      const answers = []
      worker.on("message", (message) => answers.push(message))

      const code = await new Promise((resolve) => worker.once("exit", resolve))

      expect(code).toBe(0)
      expect(answers).toEqual([])
    }, 15_000)

    test("sends the same request as the event loop for the same samples", async () => {
      const requests = await ingest()
      const now = second()
      const data = { worker: { jqs: { [now]: 42 } } }

      HireFire.configuration.buffer.absorb(data)
      const sender = new Sender(HireFire.configuration, () => false)
      await sender.report()
      await sender.close()
      await until(() => requests.length === 1)

      open()
      port.postMessage({
        type: "tick",
        data,
        state: state({ token: "thread-token" }),
      })
      await until(() => requests.length === 2)

      const [loop, thread] = requests
      expect(thread.body).toBe(loop.body)
      expect(thread.headers).toEqual(loop.headers)
    }, 15_000)

    test("handles stop before any tick, duplicate stop messages, and ticks after stop", async () => {
      const received = open()
      const finish = jest.spyOn(Sender.prototype, "finish")

      port.postMessage({ type: "stop", seconds: 1 })
      port.postMessage({ type: "stop", seconds: 1 })
      port.postMessage({
        type: "tick",
        data: { worker: { jqs: { [second()]: 1 } } },
        state: state(),
      })

      await until(() => stopped, { timeout: 1000 })
      await wait(50)
      expect(received).toEqual([{ type: "stopped" }])
      expect(finish).toHaveBeenCalledTimes(1)
    })

    test("halts the sender on stop and swallows port errors while stopping", async () => {
      const unhandled = []
      const onUnhandled = (error) => unhandled.push(error)
      process.on("unhandledRejection", onUnhandled)
      try {
        const halt = jest.spyOn(Sender.prototype, "halt")
        let onMessage
        const brokenPort = {
          on(_event, handler) {
            onMessage = handler
          },
          postMessage() {
            throw new Error("port closed")
          },
        }
        serve(brokenPort)

        onMessage({ type: "stop", seconds: 0.05 })
        await wait(50)
        expect(halt).toHaveBeenCalledTimes(1)
        expect(unhandled).toEqual([])

        let blocked
        const stuckPort = {
          on(_event, handler) {
            onMessage = handler
          },
          postMessage() {
            throw new Error("port closed")
          },
        }
        jest.spyOn(Sender.prototype, "report").mockImplementation(
          () =>
            new Promise((resolve) => {
              blocked = resolve
            }),
        )
        serve(stuckPort)
        onMessage({ type: "tick", data: {}, state: state() })
        await wait(20)
        onMessage({ type: "stop", seconds: 0.02 })
        await wait(80)
        blocked()
        await wait(20)
        expect(unhandled).toEqual([])
      } finally {
        process.off("unhandledRejection", onUnhandled)
      }
    })
  })

  describe("the stand-in configuration of the thread", () => {
    function context() {
      const posted = []
      return [
        new Context({ postMessage: (message) => posted.push(message) }),
        posted,
      ]
    }

    test("posts each line at its level", () => {
      const [stand, posted] = context()

      for (const level of ["info", "warn", "error"]) {
        stand.logger[level](`a ${level} line`)
      }

      expect(posted).toEqual(
        ["info", "warn", "error"].map((level) => ({
          type: "log",
          level,
          message: `a ${level} line`,
        })),
      )
    })

    test("reads CPU only for the process that the main side names, with one source", () => {
      const [stand] = context()
      stand.absorb({ data: {}, state: { cpu: [] } })
      expect(stand.activeCpuSources()).toEqual([])

      stand.absorb({ data: {}, state: { cpu: ["web"] } })
      const [source] = stand.activeCpuSources()
      expect(source.name).toBe("web")
      expect(stand.activeCpuSources()).toEqual([source])
    })

    test("takes the data URL and verbose logging of the app, and drops them when the app has none", () => {
      const [stand] = context()

      stand.absorb({
        data: {},
        state: { dataUrl: "http://127.0.0.1:1", verbose: "1" },
      })
      expect(process.env.HIREFIRE_DATA_URL).toBe("http://127.0.0.1:1")
      expect(process.env.HIREFIRE_VERBOSE).toBe("1")

      stand.absorb({ data: {}, state: { dataUrl: null } })
      expect(process.env.HIREFIRE_DATA_URL).toBeUndefined()
      expect(process.env.HIREFIRE_VERBOSE).toBeUndefined()
    })
  })
})
