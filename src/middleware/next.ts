import { processRequestQueueTime } from "../middleware"

export type NextMiddleware = (request: any, event?: any) => any

function readRequestStart(nextRequest: any): void {
  return processRequestQueueTime(
    () => nextRequest.headers.get("X-Request-Start"),
    () => nextRequest.headers.get("X-Queue-Start"),
    nextRequest,
  )
}

export function middleware(nextRequest: any): any {
  const { NextResponse } = require("next/server")
  readRequestStart(nextRequest)
  return NextResponse.next()
}

export function withHireFire(userMiddleware: NextMiddleware): NextMiddleware {
  return function wrappedMiddleware(nextRequest, event) {
    readRequestStart(nextRequest)
    return userMiddleware(nextRequest, event)
  }
}
