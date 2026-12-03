const { execFile } = require("child_process")
const fs = require("fs")
const path = require("path")
const tls = require("tls")
const { local, capture, fromClient } = require("./support")
const HireFire = require("../src")
const Dispatcher = require("../src/dispatcher")

async function until(condition) {
  const deadline = Date.now() + 4000
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("the condition never held")
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

describe("the connections of a client", () => {
  let sockets
  let paths
  let holding
  let held
  let lines

  beforeEach(async () => {
    sockets = new Set()
    paths = []
    holding = false
    held = []
    const server = await local((request, response) => {
      const client = fromClient(request)
      const socket = request.socket
      const answer = () => {
        response.writeHead(200, { "HireFire-Lease-Granted": "false" })
        response.end()
      }
      if (client) paths.push(request.url)
      if (client && !sockets.has(socket)) {
        sockets.add(socket)
        socket.on("close", () => sockets.delete(socket))
      }
      request.resume().on("end", () => {
        if (client && holding) held.push(answer)
        else answer()
      })
    })
    server.keepAliveTimeout = 60_000

    process.env.HIREFIRE_TOKEN = "test-token-value"
    process.env.HIREFIRE_DATA_URL = `http://127.0.0.1:${server.address().port}`
    HireFire.configure((config) => config.dyno("worker", () => 1))
    lines = capture()
    HireFire.configuration.buffer.sample("worker", "jqs", 1)
    await until(() => paths.length === 2)
  })

  function dispatcher() {
    return HireFire.configuration.dispatcher
  }

  test("are one for its dispatches and one for the lease, kept open between requests", async () => {
    expect(paths.sort()).toEqual(["/metrics/ingest", "/metrics/lease"])
    await new Promise((resolve) => setTimeout(resolve, 50))

    expect(sockets.size).toBe(2)
  }, 10_000)

  test("are closed by a stop", async () => {
    await dispatcher().stop()

    await until(() => sockets.size === 0)
  }, 10_000)

  test("are closed by a stop without a flush", async () => {
    await dispatcher().stop({ flush: false })

    await until(() => sockets.size === 0)
  }, 10_000)

  test("are closed when the request ends that a stop gave up on", async () => {
    jest.replaceProperty(Dispatcher, "JOIN_TIMEOUT", 0.05)
    holding = true
    HireFire.configuration.buffer.sample("worker", "jqs", 1)
    await until(() => held.length === 1)

    await dispatcher().stop()

    expect(paths[2]).toBe("/metrics/ingest")
    expect(lines).toContainEqual([
      "warn",
      "[HireFire] The dispatch loop did not stop within 0.05 seconds. The final flush is skipped.",
    ])
    expect(sockets.size).toBeGreaterThan(0)
    held.forEach((answer) => answer())
    await until(() => sockets.size === 0)
  }, 10_000)
})

async function unverified() {
  const fixtures = path.join(__dirname, "fixtures", "tls")
  const sockets = new Set()
  const received = []
  const server = tls.createServer(
    {
      key: fs.readFileSync(path.join(fixtures, "self-signed.key")),
      cert: fs.readFileSync(path.join(fixtures, "self-signed.crt")),
    },
    (socket) => socket.on("data", (chunk) => received.push(chunk)),
  )
  server.on("connection", (socket) => {
    sockets.add(socket)
    socket.on("error", () => {})
  })
  server.on("tlsClientError", () => {})
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))

  return {
    url: `https://127.0.0.1:${server.address().port}`,
    received: () => Buffer.concat(received).toString(),
    async close() {
      sockets.forEach((socket) => socket.destroy())
      await new Promise((resolve) => server.close(resolve))
    },
  }
}

test("a server whose certificate cannot be verified receives no request", async () => {
  const server = await unverified()
  process.env.HIREFIRE_TOKEN = "test-token-value"
  process.env.HIREFIRE_DATA_URL = server.url
  const errors = () =>
    lines.filter(([level]) => level === "error").map(([, line]) => line)
  let lines

  try {
    HireFire.configure((config) => config.dyno("worker", () => 1))
    lines = capture()
    HireFire.configuration.buffer.sample("worker", "jqs", 1)
    await until(() => errors().length === 2)

    expect(await HireFire.configuration.dispatcher.stop()).toBe(true)
    expect(errors().sort()).toEqual([
      expect.stringMatching(
        /^\[HireFire\] Dispatch error: RequestError: Network error \(DEPTH_ZERO_SELF_SIGNED_CERT: self.signed certificate/,
      ),
      expect.stringMatching(
        /^\[HireFire\] Lease request error: RequestError: Network error \(DEPTH_ZERO_SELF_SIGNED_CERT: self.signed certificate/,
      ),
    ])
    expect(server.received()).toBe("")
  } finally {
    await server.close()
  }
}, 10_000)

test("a server whose certificate cannot be verified receives no request from a process with NODE_TLS_REJECT_UNAUTHORIZED=0", async () => {
  const server = await unverified()

  try {
    const logged = await new Promise((resolve) => {
      execFile(
        process.execPath,
        [path.join(__dirname, "fixtures", "host", "request.js")],
        {
          env: {
            PATH: process.env.PATH,
            HIREFIRE_TOKEN: "host-token",
            HIREFIRE_DATA_URL: server.url,
            DYNO: "web.1",
            NODE_TLS_REJECT_UNAUTHORIZED: "0",
          },
          timeout: 8_000,
        },
        (_error, _stdout, stderr) => resolve(stderr),
      )
    })

    expect(logged).toMatch(
      /\[HireFire\] Dispatch error: RequestError: Network error \(DEPTH_ZERO_SELF_SIGNED_CERT: self.signed certificate/,
    )
    expect(server.received()).toBe("")
  } finally {
    await server.close()
  }
}, 15_000)
