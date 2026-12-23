import type { Activity } from "./helpers/sample_redis"
import errors = require("../errors")
import { sample, activity } from "./helpers/sample_redis"
import { quote } from "../log"
import { unpack } from "../utility"

type QueueArg = string | readonly string[]

export type BullMQOptions = {
  connection?: string | object | undefined
  connectionOptions?: object | undefined
  prefix?: string | undefined
}

export type BullMQSizeOptions = BullMQOptions & {
  skipWorking?: boolean | undefined
}

type SizeReplies = [
  lastWait: unknown,
  wait: unknown,
  pause: unknown,
  delayed: unknown,
  prioritized: unknown,
  activity: Activity,
]

const STATES = ["wait", "paused", "active", "delayed", "prioritized", "meta"]

export async function jobQueueLatency(
  ...args: QueueArg[] | [...queues: QueueArg[], options: BullMQOptions]
): Promise<never> {
  throw new errors.JobQueueLatencyUnsupportedError("BullMQ")
}

export async function jobQueueSize(
  ...args: QueueArg[] | [...queues: QueueArg[], options: BullMQSizeOptions]
): Promise<number> {
  const { skipWorking } = unpack<BullMQSizeOptions>(args).options
  const due = (Date.now() + 1) * 0x1000 - 1

  return sample(
    args,
    STATES,
    (pipeline, key) => {
      pipeline.lindex(`${key}wait`, -1)
      pipeline.llen(`${key}wait`)
      pipeline.hget(`${key}meta`, "paused")
      pipeline.zcount(`${key}delayed`, "-inf", due)
      pipeline.zcard(`${key}prioritized`)
      activity(pipeline, key)
    },
    ([
      lastWait,
      wait,
      pause,
      delayed,
      prioritized,
      [active, running],
    ]: SizeReplies) => {
      if (pause != null) return skipWorking ? 0 : Number(running)

      return (
        Number(wait) +
        Number(delayed) +
        Number(prioritized) +
        Number(active) -
        (skipWorking ? Number(running) : 0) -
        (marker(lastWait) ? 1 : 0)
      )
    },
    { absent, prefixEnv: "HIREFIRE_BULLMQ_PREFIX" },
  )
}

export async function jobQueueWorking(
  ...args: QueueArg[] | [...queues: QueueArg[], options: BullMQOptions]
): Promise<number> {
  return sample(
    args,
    STATES,
    activity,
    ([[, running]]: [Activity]) => Number(running),
    {
      absent,
      prefixEnv: "HIREFIRE_BULLMQ_PREFIX",
    },
  )
}

function absent(queues: string[], prefix: string): Error {
  const which =
    queues.length > 0 ? `named ${queues.map(quote).join(", ")} ` : ""
  return new Error(
    `No BullMQ queue ${which}is in this Redis. HireFire reads BullMQ ` +
      `queues from Redis under the prefix ${quote(
        prefix,
      )}, so it cannot count the ` +
      "queues of BullMQ's PostgreSQL backend or those of another prefix.",
  )
}

function marker(job: unknown): boolean {
  return typeof job === "string" && job.startsWith("0:")
}

export import JobQueueLatencyUnsupportedError = errors.JobQueueLatencyUnsupportedError
