const {
  JobQueueLatencyUnsupportedError,
  jobQueueLatencyUnsupported,
} = require("../errors")
const { sample, activity } = require("./helpers/sample_redis")
const { unpack } = require("../utility")

const STATES = ["wait", "paused", "active", "delayed"]

async function jobQueueLatency(...args) {
  jobQueueLatencyUnsupported("Bull")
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
  )
}

async function jobQueueWorking(...args) {
  return sample(args, STATES, activity, ([[, running]]) => Number(running))
}

module.exports = {
  jobQueueLatency,
  jobQueueSize,
  jobQueueWorking,
  JobQueueLatencyUnsupportedError,
}
