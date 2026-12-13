const Env = require("../../env")
const { SampleIncompleteError } = require("../../errors")
const { address, reason } = require("../../log")
const { load } = require("../../optional")
const sampleRound = require("../../sample_round")
const { unpack, normalizeQueues } = require("../../utility")

const WALK_PAGE = 1000
const WALK_BUDGET = 2
const SAMPLE_REDIS_OPTIONS = {
  maxRetriesPerRequest: 1,
  connectTimeout: 5000,
  commandTimeout: 5000,
  enableOfflineQueue: true,
  retryStrategy(times) {
    return times > 2 ? null : times * 50
  },
}

const ACTIVITY = `
local active = redis.call("LRANGE", KEYS[1], 0, -1)
local running = 0
for _, id in ipairs(active) do
  running = running + redis.call("EXISTS", ARGV[1] .. id .. ":lock")
end
return {#active, running}`

async function sample(args, states, commands, count, { absent } = {}) {
  const { queues: given, options } = unpack(args)
  const named = normalizeQueues(given, { allowEmpty: true })
  const redis = connect(options)
  let refused = null
  redis.on("error", (error) => {
    refused ??= error
  })

  try {
    const queues = named.length > 0 ? named : await discover(redis, states)
    if (queues.length === 0) {
      if (absent) throw absent(named)
      return 0
    }

    const checkAbsent = Boolean(absent && named.length > 0)
    const pipeline = redis.pipeline()
    for (const queue of queues) {
      if (checkAbsent) {
        pipeline.exists(...states.map((state) => `bull:${queue}:${state}`))
      }
      commands(pipeline, `bull:${queue}:`)
    }

    const replies = (await pipeline.exec()).map(reply)
    const width = replies.length / queues.length
    let total = 0
    let found = !checkAbsent
    queues.forEach((_queue, index) => {
      const own = replies.slice(index * width, (index + 1) * width)
      if (checkAbsent) found = Number(own.shift()) > 0 || found
      total += Math.max(0, count(own))
    })
    if (!found) throw absent(named)
    return total
  } catch (error) {
    throw withReason(error, refused)
  } finally {
    try {
      await redis.quit()
    } catch {
      redis.disconnect()
    }
  }
}

function activity(pipeline, key) {
  pipeline.eval(ACTIVITY, 1, `${key}active`, key)
}

function resolve(connection) {
  const given =
    typeof connection === "string" ? Env.clean(connection) : connection
  return (
    given ||
    Env.get("REDIS_TLS_URL") ||
    Env.get("REDIS_URL") ||
    Env.get("REDISTOGO_URL") ||
    Env.get("REDISCLOUD_URL") ||
    Env.get("OPENREDIS_URL") ||
    "redis://localhost:6379/0"
  )
}

function source({ connection } = {}) {
  const target = resolve(connection)
  return typeof target === "string" ? address(target) : null
}

function connect({ connection, connectionOptions }) {
  const target = resolve(connection)

  if (typeof target.duplicate === "function") {
    return target.duplicate({ ...SAMPLE_REDIS_OPTIONS, ...connectionOptions })
  }

  const IORedis = load("ioredis")
  return typeof target === "object"
    ? new IORedis({ ...SAMPLE_REDIS_OPTIONS, ...target, ...connectionOptions })
    : new IORedis(target, {
        ...SAMPLE_REDIS_OPTIONS,
        ...herokuTls(target),
        ...connectionOptions,
      })
}

function herokuTls(url) {
  return Env.get("DYNO") && url.startsWith("rediss://")
    ? { tls: { rejectUnauthorized: false } }
    : {}
}

function discover(redis, states) {
  const round = sampleRound.getStore()
  if (!round) return walk(redis, states)

  const { host, port, path, db } = redis.options
  const key = JSON.stringify([states, host, port, path, db])
  if (!round.has(key)) {
    const pending = walk(redis, states).catch((error) => {
      if (!(error instanceof SampleIncompleteError)) round.delete(key)
      throw error
    })
    round.set(key, pending)
  }
  return round.get(key)
}

async function walk(redis, states) {
  const queue = new RegExp(`^bull:(.*):(${states.join("|")})$`)
  const names = new Set()
  const deadline = performance.now() + WALK_BUDGET * 1000
  let cursor = "0"

  do {
    if (performance.now() > deadline) {
      throw new SampleIncompleteError(
        `Listing the queues took more than ${WALK_BUDGET} seconds, because ` +
          "the Redis database holds many keys. Name the queues of this " +
          "sample, so that the keys are not walked.",
      )
    }

    const [next, keys] = await redis.scan(
      cursor,
      "MATCH",
      "bull:*",
      "COUNT",
      WALK_PAGE,
    )
    cursor = next
    for (const key of keys) {
      const match = queue.exec(key)
      if (match) names.add(match[1])
    }
  } while (cursor !== "0")

  return Array.from(names)
}

function withReason(error, refused) {
  const why = refused && refused !== error ? reason(refused) : ""
  if (!why || !(error instanceof Error)) return error

  const copy = new Error(`${error.message} (${why})`)
  Object.setPrototypeOf(copy, Object.getPrototypeOf(error))
  const descriptors = Object.getOwnPropertyDescriptors(error)
  delete descriptors.message
  delete descriptors.stack
  Object.defineProperties(copy, descriptors)
  if (typeof error.stack === "string") copy.stack = error.stack
  return copy
}

function reply([error, value]) {
  if (error) throw error
  return value
}

module.exports = { sample, activity, source }
