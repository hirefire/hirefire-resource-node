const http = require("http")
const cluster = require("cluster")
const HireFire = require("../dist")
const nock = require("nock")
const { Plan } = require("../dist/plan")
const { Adapter } = require("../dist/plan/adapter")
const { Thread } = require("../dist/dispatcher/thread")

nock.disableNetConnect()
nock.enableNetConnect(/^127\.0\.0\.1(:|$)/)

const IDENTITY_ENV = [
  "HIREFIRE_SERVICE_NAME",
  "HIREFIRE_BULLMQ_URL",
  "HIREFIRE_BULLMQ_PREFIX",
  "HIREFIRE_BULL_URL",
  "HIREFIRE_BULL_PREFIX",
  "HIREFIRE_PG_BOSS_URL",
  "HIREFIRE_PG_BOSS_SCHEMA",
  "DYNO",
  "RENDER_SERVICE_NAME",
  "RENDER_SERVICE_TYPE",
  "RENDER",
  "RENDER_CPU_COUNT",
]

const ADAPTERS = Object.getOwnPropertyDescriptors(Plan.ADAPTERS)

function restoreAdapters() {
  for (const key of Reflect.ownKeys(Plan.ADAPTERS)) delete Plan.ADAPTERS[key]
  Object.defineProperties(Plan.ADAPTERS, ADAPTERS)
}

function planAdapter(macro, fields = {}) {
  return new Adapter({
    macro: () => macro,
    packages: [],
    strategies: ["jql", "jqs"],
    ...fields,
  })
}

function capture(configuration = HireFire.configuration) {
  const lines = []
  configuration.logger = {
    info: (message) => lines.push(["info", message]),
    warn: (message) => lines.push(["warn", message]),
    error: (message) => lines.push(["error", message]),
  }
  return lines
}

const servers = new Set()

async function local(app) {
  const server = typeof app === "function" ? http.createServer(app) : app
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  servers.add(server)
  return server
}

async function closeServers() {
  for (const server of servers) {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  }
  servers.clear()
}

function fromClient(request) {
  return /^Bearer /.test(request.headers.authorization || "")
}

function silentLogger() {
  return { info() {}, warn() {}, error() {}, log() {} }
}

function freezeTime(seconds) {
  jest.spyOn(Date, "now").mockReturnValue(seconds * 1000)
  jest.spyOn(performance, "now").mockReturnValue(seconds * 1000)
}

function freezeDate(seconds = Math.floor(Date.now() / 1000)) {
  jest.spyOn(Date, "now").mockReturnValue(seconds * 1000)
  return seconds
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function until(condition, { timeout = 5000, interval = 10 } = {}) {
  const deadline = performance.now() + timeout
  while (!(await condition())) {
    if (performance.now() > deadline) {
      throw new Error("condition not met in time")
    }
    await wait(interval)
  }
}

async function withEnv(overrides, fn) {
  const keys = Object.keys(overrides)
  const previous = {}
  for (const key of keys) {
    previous[key] = process.env[key]
    const value = overrides[key]
    if (value === undefined || value === null) delete process.env[key]
    else process.env[key] = value
  }
  try {
    return await fn()
  } finally {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key]
      else process.env[key] = previous[key]
    }
  }
}

const originalReset = HireFire.reset.bind(HireFire)
HireFire.reset = async function resetWithSilentLogger(...args) {
  const result = await originalReset(...args)
  HireFire.configuration.logger = silentLogger()
  return result
}

async function resetState() {
  delete process.env.HIREFIRE_TOKEN
  delete process.env.HIREFIRE_DATA_URL
  delete process.env.HIREFIRE_VERBOSE
  delete process.env.HIREFIRE_DISPATCH_THREAD
  IDENTITY_ENV.forEach((key) => delete process.env[key])
  await HireFire.reset()
  HireFire.boot()
}

const testPath = expect.getState().testPath ?? ""
const skipGlobalReset = /[\\/]test[\\/]macro[\\/](?!helpers[\\/])/.test(
  testPath,
)

async function closeOpenHandles() {
  const dispatcher = HireFire.configuration._dispatcher
  if (dispatcher) {
    try {
      await dispatcher.stop({ flush: false })
    } catch {}
  }
  jest.restoreAllMocks()
  restoreAdapters()
  nock.cleanAll()
  nock.abortPendingRequests()
}

Thread.ENABLED = false

if (!skipGlobalReset) {
  beforeEach(async () => {
    await resetState()
  })
}

afterAll(() => {
  cluster.removeAllListeners("fork")
})

afterEach(async () => {
  await closeServers()
  await closeOpenHandles()
  if (skipGlobalReset) {
    await HireFire.reset()
  } else {
    await resetState()
  }
})

module.exports = {
  silentLogger,
  freezeTime,
  freezeDate,
  local,
  fromClient,
  planAdapter,
  capture,
  wait,
  until,
  withEnv,
}
