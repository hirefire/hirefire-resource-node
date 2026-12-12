const Env = require("./env")
const { MissingQueueError } = require("./errors")

function unpack(args) {
  const lastArg = args[args.length - 1]
  let queues = []
  let options = {}

  if (
    typeof lastArg === "object" &&
    lastArg !== null &&
    !Array.isArray(lastArg)
  ) {
    queues = args.slice(0, -1)
    options = lastArg
  } else {
    queues = args
  }

  queues = queues.flat()

  return { queues, options }
}

function normalizeQueues(queues, { allowEmpty }) {
  const names = new Set()
  for (const queue of queues) {
    const name = Env.clean(queue)
    if (name) names.add(name)
  }
  if (names.size > 0) {
    return Array.from(names)
  }
  if (allowEmpty) {
    return []
  }
  throw new MissingQueueError()
}

module.exports = { unpack, normalizeQueues }
