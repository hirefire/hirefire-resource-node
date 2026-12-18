const { JobQueueLatencyUnsupportedError } = require("../errors")
const { sample, activity } = require("./helpers/sample_redis")
const { quote } = require("../log")
const { unpack } = require("../utility")

const STATES = [
  "wait",
  "paused",
  "active",
  "delayed",
  "id",
  "meta-paused",
  "stalled-check",
]

async function jobQueueLatency(...args) {
  throw new JobQueueLatencyUnsupportedError("Bull")
}

async function jobQueueSize(...args) {
  const { skipWorking } = unpack(args).options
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
    ([wait, paused, delayed, pause, [active, running]]) => {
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

async function jobQueueWorking(...args) {
  return sample(args, STATES, activity, ([[, running]]) => Number(running), {
    absent,
    prefixEnv: "HIREFIRE_BULL_PREFIX",
  })
}

function absent(queues, prefix) {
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

module.exports = {
  jobQueueLatency,
  jobQueueSize,
  jobQueueWorking,
  JobQueueLatencyUnsupportedError,
}
