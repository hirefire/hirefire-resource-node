const cluster = require("cluster")
const http = require("http")
const path = require("path")
const { execFile } = require("child_process")
const { Worker } = require("worker_threads")
const Host = require("../src/host")
const { fromClient } = require("./support")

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

  test("a worker thread below a thread that loaded the client does not start at boot", async () => {
    const source = `
      const { parentPort } = require("worker_threads")
      const Host = require(${JSON.stringify(require.resolve("../src/host"))})
      parentPort.postMessage(Host.startsAtBoot())
    `
    const answer = await new Promise((resolve, reject) => {
      const worker = new Worker(source, { eval: true })
      worker.once("message", resolve)
      worker.once("error", reject)
    })

    expect(answer).toBe(false)
  })

  describe("in real processes", () => {
    test("a cluster primary stops at its first fork, its worker reports, and the primary reports again when it is alone", async () => {
      expect(await run("cluster")).toEqual([
        "primary booted true",
        "worker booted true",
        "primary forked false",
        "primary alone true",
      ])
    })

    test("a cluster primary that has served a request keeps reporting beside its worker", async () => {
      expect(await run("cluster", "serves")).toEqual([
        "primary booted true",
        "primary served true",
        "worker booted true",
        "primary forked true",
        "primary alone true",
      ])
    })

    test("a worker thread starts nothing beside the main thread", async () => {
      expect(await run("thread")).toEqual([
        "main booted true",
        "thread booted false",
        "main threaded true",
      ])
    })

    test("a worker thread with no client above it starts at boot, and its helper thread starts nothing", async () => {
      expect(await runFixture("thread_app.js")).toEqual([
        "app booted true",
        "app loaded again true",
        "helper booted false",
      ])
    })

    test("a worker thread starts with the first request it serves", async () => {
      expect(await run("thread", "serves")).toEqual([
        "main booted true",
        "thread booted false",
        "thread served true",
        "main threaded true",
      ])
    })

    async function runAgainstServer(name, variables = {}) {
      const paths = new Set()
      const server = http.createServer((request, response) => {
        if (fromClient(request)) paths.add(request.url)
        request.resume().on("end", () => {
          response.writeHead(200, {
            "HireFire-Lease": "granted",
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
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))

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
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
      return { outcome, paths: [...paths].sort() }
    }

    test("a process with nothing left to do exits while the loops of the client sleep", async () => {
      expect(await runAgainstServer("exit.js")).toEqual({
        outcome: 0,
        paths: ["/metrics/ingest", "/metrics/lease"],
      })
    }, 15_000)

    async function runBlocked(env = {}) {
      const arrivals = []
      const server = http.createServer((request, response) => {
        let body = ""
        request.on("data", (chunk) => (body += chunk))
        request.on("end", () => {
          if (request.url === "/metrics/ingest") {
            arrivals.push({ at: Date.now(), body })
          }
          response.end()
        })
      })
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))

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
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))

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
      })
    }, 15_000)

    test("proxy variables of the environment are not followed", async () => {
      const proxied = []
      const proxy = http.createServer((request, response) => {
        if (fromClient(request)) proxied.push(request.url)
        response.writeHead(502).end()
      })
      proxy.on("connect", (request, socket) => {
        proxied.push(request.url)
        socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n")
      })
      await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve))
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
      proxy.closeAllConnections()
      await new Promise((resolve) => proxy.close(resolve))

      expect(result).toEqual({ outcome: 0, paths: ["/metrics/ingest"] })
      expect(proxied).toEqual([])
    }, 15_000)
  })
})
