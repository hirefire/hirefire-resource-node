const {
  JobQueueLatencyUnsupportedError,
  jobQueueLatencyUnsupported,
} = require("../errors")
const { sample, activity } = require("./helpers/sample_redis")
const { unpack } = require("../utility")

const STATES = ["wait", "paused", "active", "delayed", "prioritized"]

async function jobQueueLatency(...args) {
  jobQueueLatencyUnsupported("BullMQ")
}

async function jobQueueSize(...args) {
  const { skipWorking } = unpack(args).options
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
    ([lastWait, wait, pause, delayed, prioritized, [active, running]]) => {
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
  )
}

async function jobQueueWorking(...args) {
  return sample(args, STATES, activity, ([[, running]]) => Number(running))
}

function marker(job) {
  return typeof job === "string" && job.startsWith("0:")
}

module.exports = {
  jobQueueLatency,
  jobQueueSize,
  jobQueueWorking,
  JobQueueLatencyUnsupportedError,
}
