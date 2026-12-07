const HireFire = require(".")
const { formatError } = require("./log")
const { presence } = require("./utility")

const REQUEST_QUEUE_TIME_LIMIT = 60000
const measured = new WeakSet()

function processHeaders(request) {
  try {
    if (!HireFire._samplesRequests()) return
    const trackable = request != null && typeof request === "object"
    if (trackable && measured.has(request)) return

    const headers = request?.headers
    const header =
      presence(headers?.["x-request-start"]) ||
      presence(headers?.["x-queue-start"])
    if (header === null) return

    record(header, trackable ? request : null)
  } catch (error) {
    logMiddlewareError(error)
  }
}

function processRequestQueueTime(requestStart, queueStart, request) {
  try {
    if (!HireFire._samplesRequests()) return
    const trackable = request != null && typeof request === "object"
    if (trackable && measured.has(request)) return

    const rawStart =
      typeof requestStart === "function" ? requestStart() : requestStart
    const header =
      presence(rawStart) ||
      presence(typeof queueStart === "function" ? queueStart() : queueStart)
    if (header === null) return

    record(header, trackable ? request : null)
  } catch (error) {
    logMiddlewareError(error)
  }
}

function record(header, request) {
  const requestQueueTime = calculateRequestQueueTime(header)
  if (requestQueueTime === null) return
  if (request) measured.add(request)

  const configuration = HireFire.configuration
  configuration.markHttpActive()
  const source = configuration._resolveRequestSource()
  if (source) source.sample(requestQueueTime)
  configuration.dispatcher.start()
}

function logMiddlewareError(error) {
  HireFire.configuration._once.log(
    "error",
    "middleware_error",
    error?.constructor?.name,
    () => `[HireFire] Middleware error: ${formatError(error)}`,
  )
}

function calculateRequestQueueTime(requestStart) {
  const value = parseFloat(String(requestStart).replace(/^t=/, ""))
  if (!Number.isFinite(value)) return null
  if (!(value >= 1e9)) return null

  let milliseconds
  if (value < 1e11) {
    milliseconds = value * 1000
  } else if (value < 1e14) {
    milliseconds = value
  } else if (value < 1e17) {
    milliseconds = value / 1000
  } else {
    milliseconds = value / 1_000_000
  }

  const requestQueueTime = Date.now() - Math.round(milliseconds)
  return Math.min(Math.max(requestQueueTime, 0), REQUEST_QUEUE_TIME_LIMIT)
}

module.exports = { processHeaders, processRequestQueueTime }
