import type Configuration = require("./configuration")
import Env = require("./env")

export type Level = "info" | "warn" | "error"

export interface LogTarget {
  readonly logger?: Configuration.Logger | null
}

type Thrown = Error & { errors?: Error[] }

type Named = { constructor: { name: string } }

const NAMED_ESCAPES: Record<string, string> = {
  "\n": "\\n",
  "\r": "\\r",
  "\t": "\\t",
}

function escape(character: string): string {
  const code = character.codePointAt(0)!
  const [letter, width] =
    code < 0x100 ? ["x", 2] : code < 0x10000 ? ["u", 4] : ["U", 8]
  return (
    NAMED_ESCAPES[character] ??
    `\\${letter}${code.toString(16).padStart(width, "0")}`
  )
}

function unnamedClass(error: Thrown | null | undefined): string | null {
  if (error?.toString !== Error.prototype.toString) return null

  const type: Named = Object.getPrototypeOf(error)
  const named = Object.hasOwn(error, "name") || Object.hasOwn(type, "name")
  return named ? null : type.constructor.name
}

function className(error: unknown): string {
  try {
    const name = (error as Named).constructor.name
    return typeof name === "string" && name !== "" ? name : typeof error
  } catch {
    return typeof error
  }
}

function describe(error: Thrown | null | undefined): string {
  try {
    const name = unnamedClass(error)
    const inner = error?.message === "" ? reason(error) : ""
    if (!name && !inner) return String(error)

    return Error.prototype.toString.call({
      name: name || error!.name,
      message: inner || error!.message,
    })
  } catch {
    return `an error that cannot be shown (${className(error)})`
  }
}

export function reason(error: Thrown): string {
  return error.message || error.errors?.[0]?.message || ""
}

const ADDRESS_PREFIX = /^(?:[A-Za-z][A-Za-z0-9+.-]*:\/\/|\/\/)/

export function oneLine(text: string): string {
  return text.replace(/(?! )[\p{C}\p{Z}]/gu, escape)
}

function hideFrom(run: string, rest: number): string {
  const found = run.slice(rest).search(/[?#]/)
  const query = found < 0 ? run.length : rest + found
  if (run.includes("@", query)) return `${run.slice(0, rest)}***`

  const at = run.lastIndexOf("@")
  const head =
    at >= rest
      ? `${run.slice(0, rest)}***${run.slice(at, query)}`
      : run.slice(0, query)
  return found < 0 ? head : `${head}${run[query]}***`
}

function hideRun(run: string): string {
  const start = run.indexOf("://")
  return start < 0 ? run : hideFrom(run, start + 3)
}

export function hideCredentials(text: string): string {
  return text.replace(/[^ \t\n\v\f\r]+/g, hideRun)
}

export function address(url: string): string {
  const text = String(url)
  const match = ADDRESS_PREFIX.exec(text)
  const rest = match ? match[0].length : 0
  return oneLine(hideFrom(text, rest).replace(/[?#].*$/, ""))
}

export function formatError(error: unknown): string {
  return oneLine(hideCredentials(describe(error as Thrown)))
}

export function quote(value: unknown): string {
  return oneLine(String(JSON.stringify(value)))
}

export function verbose(): boolean {
  const value = Env.get("HIREFIRE_VERBOSE")
  return value != null && !Env.turnedOff(value)
}

export function safeLog(
  logger: Configuration.Logger | null | undefined,
  level: Level,
  message: string,
): void {
  try {
    const result = logger?.[level]?.(message) as PromiseLike<void> | undefined
    if (result != null && typeof result.then === "function") {
      result.then(
        () => {},
        () => {},
      )
    }
  } catch {}
}

export class Once {
  static LIMIT = 256

  private readonly _configuration: LogTarget
  private readonly _seen: Map<string, Set<string | null>>

  constructor(configuration: LogTarget) {
    this._configuration = configuration
    this._seen = new Map()
  }

  log(
    level: Level,
    kind: string,
    message: () => string,
    key: string | null = null,
  ): void {
    if (!this._seen.has(kind)) this._seen.set(kind, new Set())
    const seen = this._seen.get(kind)!
    if (seen.has(key)) return

    if (seen.size >= Once.LIMIT) seen.delete(seen.values().next().value!)
    seen.add(key)
    safeLog(this._configuration.logger, level, message())
  }
}
