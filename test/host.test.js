const cluster = require("cluster")
const path = require("path")
const { execFile } = require("child_process")
const { Worker } = require("worker_threads")
const { Host } = require("../dist/host")
const { fromClient, local } = require("./support")

function run(...args) {
  return runFixture("report.js", ...args)
}

function runFixture(name, ...args) {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [path.join(__dirname, "fixtures", "host", name), ...args],
      {
        env: {
          PATH: process.env.PATH,
          HIREFIRE_TOKEN: "host-token",
          HIREFIRE_DATA_URL: "http://127.0.0.1:9",
          DYNO: "web.1",
        },
        timeout: 20_000,
      },
      (error, stdout, stderr) => {
        if (error) reject(new Error(`${error.message}\n${stderr}`))
        else resolve(stdout.trim().split("\n"))
      },
    )
  })
}

describe("Host", () => {
  afterEach(() => {
    delete cluster.workers.test
  })

  test("the main thread of a process without cluster workers starts at boot", () => {
    expect(Host.startsAtBoot()).toBe(true)
  })

  test("a cluster primary with a worker does not start at boot", () => {
    cluster.workers.test = {}

    expect(Host.startsAtBoot()).toBe(false)
  })

  test("a worker thread below a thread that loaded the client does not start at boot or overwrite the owner", async () => {
    const source = `
      const { parentPort, threadId, getEnvironmentData } = require("worker_threads")
      const { Host } = require(${JSON.stringify(
        require.resolve("../dist/host"),
      )})
      parentPort.postMessage({
        startsAtBoot: Host.startsAtBoot(),
        owner: getEnvironmentData("hirefire-resource"),
        threadId,
      })
    `
    const answer = await new Promise((resolve, reject) => {
      const worker = new Worker(source, { eval: true })
      worker.once("message", resolve)
      worker.once("error", reject)
    })

    expect(answer.startsAtBoot).toBe(false)
    expect(answer.owner).toBe(0)
    expect(answer.owner).not.toBe(answer.threadId)
  })

  describe("the channel to the main thread", () => {
    class Channel {
      static opened = []

      constructor(name) {
        this.name = name
        this.posted = []
        this.closed = false
        this.unrefed = false
        Channel.opened.push(this)
      }

      postMessage(data) {
        this.posted.push(data)
      }

      unref() {
        this.unrefed = true
      }

      close() {
        this.closed = true
      }

      deliver(data) {
        this.onmessage({ data })
      }
    }

    const HOST_KEY = Symbol.for("hirefire-resource:host")

    function load({
      main = false,
      owner,
      BroadcastChannel = Channel,
      setEnvironmentData = jest.fn(),
      fresh = true,
    } = {}) {
      if (fresh) Channel.opened = []
      const saved = fresh ? globalThis[HOST_KEY] : undefined
      if (fresh) delete globalThis[HOST_KEY]
      let host
      try {
        jest.isolateModules(() => {
          jest.doMock("worker_threads", () => ({
            ...jest.requireActual("worker_threads"),
            isMainThread: main,
            threadId: main ? 0 : 7,
            getEnvironmentData: () => owner,
            setEnvironmentData,
            BroadcastChannel,
          }))
          host = require("../dist/host").Host
        })
      } finally {
        jest.dontMock("worker_threads")
        if (fresh) {
          if (saved === undefined) delete globalThis[HOST_KEY]
          else globalThis[HOST_KEY] = saved
        }
      }
      return {
        host,
        channel: Channel.opened[0],
        channels: Channel.opened,
        setEnvironmentData,
      }
    }

    test("the main thread announces itself and answers each worker thread that asks", () => {
      const { host, channel, setEnvironmentData } = load({ main: true })

      expect(setEnvironmentData).toHaveBeenCalledWith("hirefire-resource", 0)
      expect(channel.name).toBe("hirefire-resource")
      expect(channel.unrefed).toBe(true)
      expect(channel.posted).toEqual(["above"])

      channel.deliver("ask")
      channel.deliver("above")

      expect(channel.posted).toEqual(["above", "above"])
      expect(host.mayHandOver()).toBe(false)
      expect(host.startsAtBoot()).toBe(true)
    })

    test("a worker thread with no client above it asks, and hands over when the main thread answers", () => {
      const { host, channel, setEnvironmentData } = load()
      const handOver = jest.fn()
      host.onHandOver(handOver)

      expect(setEnvironmentData).toHaveBeenCalledWith("hirefire-resource", 7)
      expect(channel.unrefed).toBe(true)
      expect(channel.posted).toEqual(["ask"])
      expect(host.startsAtBoot()).toBe(true)
      expect(host.mayHandOver()).toBe(true)

      channel.deliver("ask")
      expect(handOver).not.toHaveBeenCalled()

      channel.deliver("above")

      expect(handOver).toHaveBeenCalledTimes(1)
      expect(channel.closed).toBe(true)
      expect(host.startsAtBoot()).toBe(false)
      expect(host.mayHandOver()).toBe(false)
    })

    test("a worker thread that hears the main thread before the client registers its handover stops starting at boot", () => {
      const { host, channel } = load()

      channel.deliver("above")

      expect(host.startsAtBoot()).toBe(false)
    })

    test("a worker thread below a thread that loaded the client opens no channel and keeps the owner in environment data", () => {
      const { host, channel, setEnvironmentData } = load({ owner: 3 })

      expect(channel).toBeUndefined()
      expect(setEnvironmentData).not.toHaveBeenCalled()
      expect(host.startsAtBoot()).toBe(false)
      expect(host.mayHandOver()).toBe(false)
    })

    test("a second load of the host module in the same thread reuses the channel and notifies every handover listener", () => {
      const saved = globalThis[HOST_KEY]
      delete globalThis[HOST_KEY]
      Channel.opened = []
      try {
        const first = load({ fresh: false })
        const second = load({ fresh: false })

        expect(second.host).toBe(first.host)
        expect(Channel.opened).toHaveLength(1)
        expect(first.channel.posted).toEqual(["ask"])

        const handOverFirst = jest.fn()
        const handOverSecond = jest.fn()
        first.host.onHandOver(handOverFirst)
        second.host.onHandOver(handOverSecond)

        first.channel.deliver("above")

        expect(handOverFirst).toHaveBeenCalledTimes(1)
        expect(handOverSecond).toHaveBeenCalledTimes(1)
        expect(first.host.startsAtBoot()).toBe(false)
        expect(second.host.startsAtBoot()).toBe(false)
      } finally {
        if (saved === undefined) delete globalThis[HOST_KEY]
        else globalThis[HOST_KEY] = saved
      }
    })

    test("a worker thread whose channel cannot be opened keeps the rule of the environment data", () => {
      const { host } = load({
        BroadcastChannel: function () {
          throw new Error("no channel")
        },
      })

      expect(host.startsAtBoot()).toBe(true)
      expect(host.mayHandOver()).toBe(false)
    })
  })

  describe("in real processes", () => {
    test("a cluster primary stops at its first fork, its worker reports, and the primary reports again when it is alone", async () => {
      expect(await run("cluster")).toEqual([
        "primary booted true",
        "worker booted true",
        "primary forked false",
        "primary alone true",
      ])
    }, 15_000)

    test("a cluster primary that has served a request keeps reporting beside its worker", async () => {
      expect(await run("cluster", "serves")).toEqual([
        "primary booted true",
        "primary served true",
        "worker booted true",
        "primary forked true",
        "primary alone true",
      ])
    }, 15_000)

    test("a worker thread starts nothing beside the main thread", async () => {
      expect(await run("thread")).toEqual([
        "main booted true",
        "thread booted false",
        "main threaded true",
      ])
    }, 15_000)

    test("a worker thread with no client above it starts at boot, and its helper thread starts nothing", async () => {
      expect(await runFixture("thread_app.js")).toEqual([
        "app booted true",
        "app loaded again true",
        "helper booted false",
      ])
    }, 15_000)

    test("a worker thread that loaded the client before the main thread stops when the main thread loads it", async () => {
      expect(await runFixture("late_main.js")).toEqual([
        "thread booted true",
        "main booted true",
        "thread running false",
      ])
    }, 15_000)

    test("a worker thread that has served a request keeps reporting when the main thread loads the client", async () => {
      expect(await runFixture("late_main.js", "serves")).toEqual([
        "thread booted true",
        "main booted true",
        "thread running true",
      ])
    }, 15_000)

    test("a worker thread that cannot open the channel starts as before", async () => {
      expect(await runFixture("late_main.js", "nochannel")).toEqual([
        "thread booted true",
        "main booted true",
        "thread running true",
      ])
    }, 15_000)

    test("a worker thread starts with the first request it serves", async () => {
      expect(await run("thread", "serves")).toEqual([
        "main booted true",
        "thread booted false",
        "thread served true",
        "main threaded true",
      ])
    }, 15_000)

    async function runAgainstServer(name, variables = {}) {
      const paths = new Set()
      const leases = new Set()
      const server = await local((request, response) => {
        if (fromClient(request)) {
          paths.add(request.url)
          if (request.url === "/metrics/lease") {
            leases.add(request.headers["hirefire-process-id"])
          }
        }
        request.resume().on("end", () => {
          response.writeHead(200, {
            "HireFire-Lease-Granted": "true",
            "HireFire-Lease-TTL": "5",
            "HireFire-Sample-Frequency": "1",
            "HireFire-Dispatch-Frequency": "1",
          })
          response.end(
            JSON.stringify({
              job_queues: [{ name: "worker", strategy: "jqs" }],
            }),
          )
        })
      })

      const outcome = await new Promise((resolve) => {
        execFile(
          process.execPath,
          [path.join(__dirname, "fixtures", "host", name)],
          {
            env: {
              PATH: process.env.PATH,
              HIREFIRE_TOKEN: "host-token",
              HIREFIRE_DATA_URL: `http://127.0.0.1:${server.address().port}`,
              DYNO: "web.1",
              ...variables,
            },
            timeout: 6_000,
          },
          (error) => resolve(error ? error.signal || error.code : 0),
        )
      })
      return { outcome, paths: [...paths].sort(), leases: leases.size }
    }

    test("a process with nothing left to do exits while the loops of the client sleep", async () => {
      expect(await runAgainstServer("exit.js")).toEqual({
        outcome: 0,
        paths: ["/metrics/ingest", "/metrics/lease"],
        leases: 1,
      })
    }, 15_000)

    test("a worker thread that loads the client after the main thread, but was made before it, asks for no lease", async () => {
      expect(await runAgainstServer("thread_before_client.js")).toEqual({
        outcome: 0,
        paths: ["/metrics/ingest", "/metrics/lease"],
        leases: 1,
      })
    }, 15_000)

    async function runBlocked(env = {}) {
      const arrivals = []
      const server = await local((request, response) => {
        let body = ""
        request.on("data", (chunk) => (body += chunk))
        request.on("end", () => {
          if (fromClient(request) && request.url === "/metrics/ingest") {
            arrivals.push({ at: Date.now(), body })
          }
          response.end()
        })
      })

      const [from, to] = await new Promise((resolve, reject) => {
        execFile(
          process.execPath,
          [path.join(__dirname, "fixtures", "host", "blocked.js")],
          {
            env: {
              PATH: process.env.PATH,
              HIREFIRE_TOKEN: "host-token",
              HIREFIRE_DATA_URL: `http://127.0.0.1:${server.address().port}`,
              DYNO: "web.1",
              ...env,
            },
            timeout: 15_000,
          },
          (error, stdout) =>
            error
              ? reject(error)
              : resolve(stdout.trim().split(" ").map(Number)),
        )
      })

      return {
        during: arrivals.filter(({ at }) => at >= from && at < to),
        after: arrivals.filter(({ at }) => at >= to),
      }
    }

    test("a process keeps sending request queue time while its event loop is blocked", async () => {
      const { during } = await runBlocked()

      expect(during.length).toBeGreaterThanOrEqual(3)
      expect(
        during.some(({ body }) => /"rqt":\{"\d+":\[2\d{3},1\]/.test(body)),
      ).toBe(true)
    }, 20_000)

    test("a process with HIREFIRE_DISPATCH_THREAD=false sends from its event loop, so nothing while it is blocked", async () => {
      const { during, after } = await runBlocked({
        HIREFIRE_DISPATCH_THREAD: "false",
      })

      expect(during).toEqual([])
      expect(
        after.some(({ body }) => /"rqt":\{"\d+":\[2\d{3},1\]/.test(body)),
      ).toBe(true)
    }, 20_000)

    test("a process that never calls configure starts with its first request", async () => {
      expect(await runAgainstServer("request.js")).toEqual({
        outcome: 0,
        paths: ["/metrics/ingest"],
        leases: 0,
      })
    }, 15_000)

    test("proxy variables of the environment are not followed", async () => {
      const proxied = []
      const proxy = await local((request, response) => {
        if (fromClient(request)) proxied.push(request.url)
        response.writeHead(502).end()
      })
      proxy.on("connect", (request, socket) => {
        proxied.push(request.url)
        socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n")
      })
      const url = `http://127.0.0.1:${proxy.address().port}`

      const result = await runAgainstServer("request.js", {
        NODE_USE_ENV_PROXY: "1",
        HTTP_PROXY: url,
        HTTPS_PROXY: url,
        ALL_PROXY: url,
        http_proxy: url,
        https_proxy: url,
        all_proxy: url,
      })

      expect(result).toEqual({
        outcome: 0,
        paths: ["/metrics/ingest"],
        leases: 0,
      })
      expect(proxied).toEqual([])
    }, 15_000)
  })
})
