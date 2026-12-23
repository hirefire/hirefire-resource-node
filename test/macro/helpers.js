const Configuration = require("../../dist/configuration")
const { Sampler } = require("../../dist/sampler")
const { capture, withEnv } = require("../support")

const REAL_TIMERS = [
  "nextTick",
  "setImmediate",
  "clearImmediate",
  "setInterval",
  "clearInterval",
  "setTimeout",
  "clearTimeout",
  "queueMicrotask",
  "hrtime",
  "performance",
]

function expectIntegerCount(value) {
  expect(typeof value).toBe("number")
  expect(Number.isFinite(value)).toBe(true)
  expect(Number.isInteger(value)).toBe(true)
}

function expectLatencyNumber(value) {
  expect(typeof value).toBe("number")
  expect(Number.isFinite(value)).toBe(true)
}

function useFakeClock(now = Date.now()) {
  jest.useFakeTimers({ now, doNotFake: REAL_TIMERS })
}

async function running(redis, queue, ...ids) {
  await redis.lpush(`bull:${queue}:active`, ...ids)
  for (const id of ids) await redis.set(`bull:${queue}:${id}:lock`, "token")
}

async function planSample({
  adapter,
  strategy = "jqs",
  queues = ["default"],
  options,
  env,
}) {
  const configuration = new Configuration()
  const lines = capture(configuration)
  return withEnv(env, async () => {
    const entry = { name: "worker", adapter, strategy, queues }
    if (options !== undefined) entry.options = options
    await new Sampler(configuration).round([entry], () => true)
    expect(lines.filter(([level]) => level === "error")).toEqual([])
    return configuration.buffer.flush().worker
  })
}

module.exports = {
  expectIntegerCount,
  expectLatencyNumber,
  planSample,
  running,
  useFakeClock,
}
