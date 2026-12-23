import type { ChainableCommander, Redis, RedisOptions } from "ioredis"
import Env = require("../../env")
import { SampleIncompleteError } from "../../errors"
import { address, reason } from "../../log"
import { load } from "../../optional"
import { sampleRound } from "../../sample_round"
import { unpack, normalizeQueues } from "../../utility"

type Connection = string | object | undefined

interface SampleOptions {
  connection?: Connection
  connectionOptions?: object | undefined
  prefix?: string | undefined
}

interface Lookup {
  absent?: (queues: string[], prefix: string) => Error
  prefixEnv?: string
}

export type Activity = [active: unknown, running: unknown]

const DEFAULT_PREFIX = "bull"
const WALK_PAGE = 1000
const WALK_BUDGET = 2
const SAMPLE_REDIS_OPTIONS = {
  maxRetriesPerRequest: 1,
  connectTimeout: 5000,
  commandTimeout: 5000,
  enableOfflineQueue: true,
  retryStrategy(times: number): number | null {
    return times > 2 ? null : times * 50
  },
} satisfies RedisOptions

const ACTIVITY = `
local active = redis.call("LRANGE", KEYS[1], 0, -1)
local running = 0
for _, id in ipairs(active) do
  running = running + redis.call("EXISTS", ARGV[1] .. id .. ":lock")
end
return {#active, running}`

export async function sample<Replies extends unknown[]>(
  args: readonly unknown[],
  states: string[],
  commands: (pipeline: ChainableCommander, key: string) => void,
  count: (replies: Replies) => number,
  { absent, prefixEnv }: Lookup = {},
): Promise<number> {
  const { queues: given, options } = unpack<SampleOptions>(args)
  const named = normalizeQueues(given, { allowEmpty: true })
  const prefix = resolvePrefix(options.prefix, prefixEnv)
  const redis = connect(options)
  let refused = null as Error | null
  redis.on("error", (error) => {
    refused ??= error
  })

  try {
    const queues =
      named.length > 0 ? named : await discover(redis, states, prefix)
    if (queues.length === 0) {
      if (absent) throw absent(named, prefix)
      return 0
    }

    const checkAbsent = Boolean(absent && named.length > 0)
    const pipeline = redis.pipeline()
    for (const queue of queues) {
      if (checkAbsent) {
        pipeline.exists(...states.map((state) => `${prefix}:${queue}:${state}`))
      }
      commands(pipeline, `${prefix}:${queue}:`)
    }

    const replies = (await pipeline.exec())!.map(reply)
    const width = replies.length / queues.length
    let total = 0
    let found = !checkAbsent
    queues.forEach((_queue, index) => {
      const own = replies.slice(index * width, (index + 1) * width)
      if (checkAbsent) found = Number(own.shift()) > 0 || found
      total += Math.max(0, count(own as Replies))
    })
    if (!found) throw absent!(named, prefix)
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

export function activity(pipeline: ChainableCommander, key: string): void {
  pipeline.eval(ACTIVITY, 1, `${key}active`, key)
}

function resolve(connection: Connection): string | object {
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

export function source({ connection }: SampleOptions = {}): string | null {
  const target = resolve(connection)
  return typeof target === "string" ? address(target) : null
}

function connect({ connection, connectionOptions }: SampleOptions): Redis {
  const target = resolve(connection)

  if (typeof (target as Redis).duplicate === "function") {
    return (target as Redis).duplicate({
      ...SAMPLE_REDIS_OPTIONS,
      ...connectionOptions,
    })
  }

  const { url, ...given } = (
    typeof target === "string" ? { url: target } : target
  ) as { url?: string }
  const options = {
    ...SAMPLE_REDIS_OPTIONS,
    ...herokuTls(url),
    ...given,
    ...connectionOptions,
  }

  const IORedis = load("ioredis") as typeof Redis
  return url ? new IORedis(url, options) : new IORedis(options)
}

function herokuTls(url: string | undefined): Pick<RedisOptions, "tls"> {
  return Env.get("DYNO") && url?.startsWith("rediss://")
    ? { tls: { rejectUnauthorized: false } }
    : {}
}

function resolvePrefix(value: unknown, envName: string | undefined): string {
  return (
    Env.clean(value) ?? (envName ? Env.get(envName) : null) ?? DEFAULT_PREFIX
  )
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

function escapeGlob(value: string): string {
  return value.replace(/[\\*?[\]]/g, "\\$&")
}

function discover(
  redis: Redis,
  states: string[],
  prefix: string,
): Promise<string[]> {
  const round = sampleRound.getStore()
  if (!round) return walk(redis, states, prefix)

  const { host, port, path, db, sentinels, name } = redis.options
  const key = JSON.stringify([
    prefix,
    states,
    host,
    port,
    path,
    db,
    sentinelKey(sentinels),
    name,
  ])
  if (!round.has(key)) {
    const pending = walk(redis, states, prefix).catch((error: unknown) => {
      if (!(error instanceof SampleIncompleteError)) round.delete(key)
      throw error
    })
    round.set(key, pending)
  }
  return round.get(key)!
}

function sentinelKey(sentinels: unknown): unknown {
  if (!Array.isArray(sentinels)) return sentinels

  return (sentinels as unknown[])
    .map((entry) =>
      entry && typeof entry === "object" && !Array.isArray(entry)
        ? Object.keys(entry)
            .sort()
            .map((field) => [field, (entry as Record<string, unknown>)[field]])
        : entry,
    )
    .map((entry) => JSON.stringify(entry))
    .sort()
}

async function walk(
  redis: Redis,
  states: string[],
  prefix: string,
): Promise<string[]> {
  const queue = new RegExp(
    `^${escapeRegex(prefix)}:(.*):(${states.join("|")})$`,
  )
  const pattern = `${escapeGlob(prefix)}:*`
  const names = new Set<string>()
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
      pattern,
      "COUNT",
      WALK_PAGE,
    )
    cursor = next
    for (const key of keys) {
      const match = queue.exec(key)
      if (match) names.add(match[1]!)
    }
  } while (cursor !== "0")

  return Array.from(names)
}

function withReason(error: unknown, refused: Error | null): unknown {
  const why = refused && refused !== error ? reason(refused) : ""
  if (!why || !(error instanceof Error)) return error

  const copy = new Error(`${error.message} (${why})`)
  Object.setPrototypeOf(copy, Object.getPrototypeOf(error))
  const descriptors: PropertyDescriptorMap =
    Object.getOwnPropertyDescriptors(error)
  delete descriptors.message
  delete descriptors.stack
  Object.defineProperties(copy, descriptors)
  if (typeof error.stack === "string") copy.stack = error.stack
  return copy
}

function reply([error, value]: [Error | null, unknown]): unknown {
  if (error) throw error
  return value
}
