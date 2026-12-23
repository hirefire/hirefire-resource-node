import HireFire = require(".")
import Env = require("./env")
import { formatError } from "./log"

interface Request {
  headers?: Record<string, unknown>
}

const REQUEST_QUEUE_TIME_LIMIT = 60000
const measured = new WeakSet<object>()

export function processHeaders(request: Request | null | undefined): void {
  try {
    if (!HireFire.configuration.samplesRequests()) return
    const trackable = request != null && typeof request === "object"
    if (trackable && measured.has(request)) return

    const headers = request?.headers
    const header =
      Env.clean(headers?.["x-request-start"]) ||
      Env.clean(headers?.["x-queue-start"])
    if (header === null) return

    record(header, trackable ? request : null)
  } catch (error) {
    logMiddlewareError(error)
  }
}

export function processRequestQueueTime(
  requestStart: unknown,
  queueStart: unknown,
  request: unknown,
): void {
  try {
    if (!HireFire.configuration.samplesRequests()) return
    const trackable = request != null && typeof request === "object"
    if (trackable && measured.has(request)) return

    const rawStart: unknown =
      typeof requestStart === "function" ? requestStart() : requestStart
    const header =
      Env.clean(rawStart) ||
      Env.clean(typeof queueStart === "function" ? queueStart() : queueStart)
    if (header === null) return

    record(header, trackable ? request : null)
  } catch (error) {
    logMiddlewareError(error)
  }
}

function record(header: string, request: object | null): void {
  const requestQueueTime = calculateRequestQueueTime(header)
  if (requestQueueTime === null) return
  if (request) measured.add(request)

  HireFire.configuration.sampleRequestQueueTime(requestQueueTime)
}

function logMiddlewareError(error: unknown): void {
  HireFire.configuration.once.log(
    "error",
    "middleware_error",
    () => `[HireFire] Middleware error: ${formatError(error)}`,
    (error as Error | null)?.constructor?.name,
  )
}

function calculateRequestQueueTime(requestStart: string): number | null {
  const value = parseFloat(String(requestStart).replace(/^t=/, ""))
  if (!Number.isFinite(value)) return null
  if (!(value >= 1e9)) return null

  let milliseconds: number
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
