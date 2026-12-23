import type { LogTarget } from "./log"
import http = require("http")
import https = require("https")
import Env = require("./env")
import { RequestError } from "./errors"
import { reason } from "./log"
import { VERSION } from "./version"

export interface RequestTarget extends LogTarget {
  readonly token: string | null | undefined
  _warnPlainHttpDataUrlOnce(host: string): void
}

interface Transport {
  Agent: new (options: http.AgentOptions) => http.Agent
  request(
    options: https.RequestOptions,
    callback: (response: http.IncomingMessage) => void,
  ): http.ClientRequest
}

interface TransportError extends RequestError {
  retriable?: boolean
}

type Read = (response: http.IncomingMessage) => Promise<string>

const STALE_CONNECTION_CODES = ["ECONNRESET", "ECONNABORTED", "EPIPE"]
const DEFAULT_URL = "https://data.hirefire.io"
const USER_AGENT = `hirefire-resource-node/${VERSION}`
const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"]

function staleConnection(code: string | undefined): boolean {
  return (
    STALE_CONNECTION_CODES.includes(code!) || String(code).startsWith("HPE_")
  )
}

export class Response {
  readonly status: number
  readonly headers: http.IncomingHttpHeaders
  readonly body: string

  constructor(status: number, headers: http.IncomingHttpHeaders, body: string) {
    this.status = status
    this.headers = headers
    this.body = body
  }

  get ok(): boolean {
    return this.status >= 200 && this.status < 300
  }

  get unauthorized(): boolean {
    return this.status === 401
  }

  get tooLarge(): boolean {
    return this.status === 413
  }

  integer(name: string): number | null {
    const text = String(this.headers[name.toLowerCase()]).trim()
    if (!/^\d+$/.test(text)) return null
    const value = Number(text)
    return value > 0 ? value : null
  }
}

export class Client {
  static MAX_BODY_BYTES = 131072
  static TIMEOUT = 5

  private readonly _configuration: RequestTarget
  private readonly _agents: Map<Transport, http.Agent>
  private readonly _pending: Set<Promise<Response>>

  constructor(configuration: RequestTarget) {
    this._configuration = configuration
    this._agents = new Map()
    this._pending = new Set()
  }

  async submitSamples(body: string): Promise<Response> {
    const response = await this._execute(
      "/metrics/ingest",
      { "Content-Type": "application/json", ...this._credentials() },
      body,
      (stream) => this._drain(stream),
    )

    if (response.ok || response.unauthorized || response.tooLarge) {
      return response
    }
    throw new RequestError(
      `Ingest request failed with ${response.status} status.`,
    )
  }

  async requestLease(processId: string): Promise<Response> {
    return this._execute(
      "/metrics/lease",
      { ...this._credentials(), "HireFire-Process-ID": processId },
      undefined,
      (stream) => this._read(stream),
    )
  }

  async close(): Promise<void> {
    if (this._pending.size > 0) {
      let timer: NodeJS.Timeout | undefined
      try {
        await Promise.race([
          Promise.allSettled(this._pending),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, Client.TIMEOUT * 1000).unref()
          }),
        ])
      } finally {
        clearTimeout(timer)
      }
    }
    for (const agent of this._agents.values()) {
      try {
        agent.destroy()
      } catch {}
    }
    this._agents.clear()
  }

  private async _execute(
    path: string,
    headers: http.OutgoingHttpHeaders,
    body: string | undefined,
    read: Read,
  ): Promise<Response> {
    const run = this._request(path, headers, body, read)
    this._pending.add(run)
    try {
      return await run
    } finally {
      this._pending.delete(run)
    }
  }

  private async _request(
    path: string,
    headers: http.OutgoingHttpHeaders,
    body: string | undefined,
    read: Read,
  ): Promise<Response> {
    const uri = new URL(this._baseUrl() + path)
    const transport: Transport = uri.protocol === "https:" ? https : http
    const controller = new AbortController()
    const abort = () => controller.abort()
    let lastTurn: NodeJS.Immediate | undefined
    const deadline = setTimeout(() => {
      // The answer to a post may have come while the event loop was blocked, so it
      // gets one more turn. A lease that was granted so long ago is not worth it.
      if (body === undefined) abort()
      else lastTurn = setImmediate(abort)
    }, Client.TIMEOUT * 1000).unref()
    const options: https.RequestOptions & {
      headers: http.OutgoingHttpHeaders
    } = {
      method: "POST",
      hostname: uri.hostname.replace(/^\[|\]$/g, ""),
      port: uri.port,
      path: uri.pathname,
      headers: { "User-Agent": USER_AGENT, ...headers },
      signal: controller.signal,
      agent: this._agentFor(transport),
      rejectUnauthorized: true,
    }
    if (body !== undefined) {
      options.headers["Content-Length"] = Buffer.byteLength(body)
    }

    try {
      return await this._attempt(transport, options, body, read).catch(
        (error: TransportError) => {
          if (!error.retriable || controller.signal.aborted) throw error
          return this._attempt(transport, options, body, read)
        },
      )
    } catch (error) {
      throw controller.signal.aborted
        ? new RequestError("Request timed out.")
        : error
    } finally {
      clearTimeout(deadline)
      clearImmediate(lastTurn)
    }
  }

  private _attempt(
    transport: Transport,
    options: https.RequestOptions,
    body: string | undefined,
    read: Read,
  ): Promise<Response> {
    return new Promise<Response>((resolve, reject) => {
      const fail = (error: NodeJS.ErrnoException) =>
        reject(this._transportError(error, request.reusedSocket))
      const request = transport.request(options, (response) => {
        read(response).then(
          (text) =>
            resolve(new Response(response.statusCode!, response.headers, text)),
          fail,
        )
      })
      request.on("error", fail)
      if (body !== undefined) request.write(body)
      request.end()
    })
  }

  private _drain(response: http.IncomingMessage): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      response.resume()
      response.on("end", () => resolve(""))
      response.on("error", reject)
    })
  }

  private _read(response: http.IncomingMessage): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const chunks: Buffer[] = []
      let size = 0
      const oversized = () => {
        response.destroy()
        reject(
          new RequestError(
            `Response body exceeded ${Client.MAX_BODY_BYTES} bytes (status ${response.statusCode}).`,
          ),
        )
      }

      if (Number(response.headers["content-length"]) > Client.MAX_BODY_BYTES) {
        oversized()
        return
      }

      response.on("data", (chunk: Buffer) => {
        size += chunk.length
        if (size > Client.MAX_BODY_BYTES) oversized()
        else chunks.push(chunk)
      })
      response.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
      response.on("error", reject)
    })
  }

  private _agentFor(transport: Transport): http.Agent {
    if (!this._agents.has(transport)) {
      this._agents.set(
        transport,
        new transport.Agent({ keepAlive: true, maxSockets: 1 }),
      )
    }
    return this._agents.get(transport)!
  }

  private _transportError(
    error: NodeJS.ErrnoException,
    reusedSocket: boolean,
  ): RequestError {
    if (error instanceof RequestError) return error
    if (error.code === "ETIMEDOUT") {
      return new RequestError("Request timed out.")
    }

    const requestError: TransportError = new RequestError(
      `Network error (${error.code || error.name}: ${reason(error)}).`,
    )
    requestError.retriable = reusedSocket && staleConnection(error.code)
    return requestError
  }

  private _credentials(): { Authorization: string } {
    const token = this._configuration.token
    if (!token) {
      throw new RequestError(
        "HireFire token is not set. Set HIREFIRE_TOKEN or config.token to enable metric dispatch.",
      )
    }
    return { Authorization: `Bearer ${token}` }
  }

  private _baseUrl(): string {
    const url = Env.get("HIREFIRE_DATA_URL") ?? DEFAULT_URL
    const uri = URL.canParse(url) ? new URL(url) : null
    if (!uri || !["http:", "https:"].includes(uri.protocol) || !uri.hostname) {
      throw new RequestError(
        "HIREFIRE_DATA_URL must be an http or https URL with a host.",
      )
    }
    if (uri.protocol === "http:" && !LOCAL_HOSTS.includes(uri.hostname)) {
      this._configuration._warnPlainHttpDataUrlOnce(uri.hostname)
    }
    return uri.origin + uri.pathname.replace(/\/+$/, "")
  }
}
