import type { Activity } from "./helpers/sample_redis"
import errors = require("../errors")
import { sample, activity } from "./helpers/sample_redis"
import { quote } from "../log"
import { unpack } from "../utility"

type QueueArg = string | readonly string[]

export type BullOptions = {
  connection?: string | object | undefined
  connectionOptions?: object | undefined
  prefix?: string | undefined
}

export type BullSizeOptions = BullOptions & {
  skipWorking?: boolean | undefined
}

type SizeReplies = [
  wait: unknown,
  paused: unknown,
  delayed: unknown,
  pause: unknown,
  activity: Activity,
]

const STATES = [
  "wait",
  "paused",
  "active",
  "delayed",
  "id",
  "meta-paused",
  "stalled-check",
]

export async function jobQueueLatency(
  ...args: QueueArg[] | [...queues: QueueArg[], options: BullOptions]
): Promise<never> {
  throw new errors.JobQueueLatencyUnsupportedError("Bull")
}

export async function jobQueueSize(
  ...args: QueueArg[] | [...queues: QueueArg[], options: BullSizeOptions]
): Promise<number> {
  const { skipWorking } = unpack<BullSizeOptions>(args).options
  const due = (Date.now() + 1) * 0x1000 - 1

  return sample(
    args,
    STATES,
    (pipeline, key) => {
      pipeline.llen(`${key}wait`)
      pipeline.llen(`${key}paused`)
      pipeline.zcount(`${key}delayed`, "-inf", due)
      pipeline.exists(`${key}meta-paused`)
      activity(pipeline, key)
    },
    ([wait, paused, delayed, pause, [active, running]]: SizeReplies) => {
      if (Number(pause) === 1) return skipWorking ? 0 : Number(running)

      return (
        Number(wait) +
        Number(paused) +
        Number(delayed) +
        Number(active) -
        (skipWorking ? Number(running) : 0)
      )
    },
    { absent, prefixEnv: "HIREFIRE_BULL_PREFIX" },
  )
}

export async function jobQueueWorking(
  ...args: QueueArg[] | [...queues: QueueArg[], options: BullOptions]
): Promise<number> {
  return sample(
    args,
    STATES,
    activity,
    ([[, running]]: [Activity]) => Number(running),
    {
      absent,
      prefixEnv: "HIREFIRE_BULL_PREFIX",
    },
  )
}

function absent(queues: string[], prefix: string): Error {
  const which =
    queues.length > 0 ? `named ${queues.map(quote).join(", ")} ` : ""
  return new Error(
    `No Bull queue ${which}is in this Redis. HireFire reads Bull ` +
      `queues from Redis under the prefix ${quote(
        prefix,
      )}, so it cannot count ` +
      "queues under another prefix or queues that have never had a job or worker.",
  )
}

export import JobQueueLatencyUnsupportedError = errors.JobQueueLatencyUnsupportedError
