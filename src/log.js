const Env = require("./env")

const NAMED_ESCAPES = { "\n": "\\n", "\r": "\\r", "\t": "\\t" }

function escape(character) {
  const code = character.codePointAt(0)
  const [letter, width] =
    code < 0x100 ? ["x", 2] : code < 0x10000 ? ["u", 4] : ["U", 8]
  return (
    NAMED_ESCAPES[character] ??
    `\\${letter}${code.toString(16).padStart(width, "0")}`
  )
}

function unnamedClass(error) {
  if (error?.toString !== Error.prototype.toString) return null

  const type = Object.getPrototypeOf(error)
  const named = Object.hasOwn(error, "name") || Object.hasOwn(type, "name")
  return named ? null : type.constructor.name
}

function className(error) {
  try {
    const name = error.constructor.name
    return typeof name === "string" && name !== "" ? name : typeof error
  } catch {
    return typeof error
  }
}

function describe(error) {
  try {
    const name = unnamedClass(error)
    const inner = error?.message === "" ? reason(error) : ""
    if (!name && !inner) return String(error)

    return Error.prototype.toString.call({
      name: name || error.name,
      message: inner || error.message,
    })
  } catch {
    return `an error that cannot be shown (${className(error)})`
  }
}

function reason(error) {
  return error.message || error.errors?.[0]?.message || ""
}

const ADDRESS_PREFIX = /^(?:[A-Za-z][A-Za-z0-9+.-]*:\/\/|\/\/)/

function oneLine(text) {
  return text.replace(/(?! )[\p{C}\p{Z}]/gu, escape)
}

function hideFrom(run, rest) {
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

function hideRun(run) {
  const start = run.indexOf("://")
  return start < 0 ? run : hideFrom(run, start + 3)
}

function hideCredentials(text) {
  return text.replace(/[^ \t\n\v\f\r]+/g, hideRun)
}

function address(url) {
  const text = String(url)
  const match = ADDRESS_PREFIX.exec(text)
  const rest = match ? match[0].length : 0
  return oneLine(hideFrom(text, rest).replace(/[?#].*$/, ""))
}

function formatError(error) {
  return oneLine(hideCredentials(describe(error)))
}

function quote(value) {
  return oneLine(String(JSON.stringify(value)))
}

function verbose() {
  const value = Env.get("HIREFIRE_VERBOSE")
  return value != null && !Env.turnedOff(value)
}

function safeLog(logger, level, message) {
  try {
    const result = logger?.[level]?.(message)
    if (result != null && typeof result.then === "function") {
      result.then(
        () => {},
        () => {},
      )
    }
  } catch {}
}

class Once {
  static LIMIT = 256

  constructor(configuration) {
    this._configuration = configuration
    this._seen = new Map()
  }

  log(level, kind, message, key = null) {
    if (!this._seen.has(kind)) this._seen.set(kind, new Set())
    const seen = this._seen.get(kind)
    if (seen.has(key)) return

    if (seen.size >= Once.LIMIT) seen.delete(seen.values().next().value)
    seen.add(key)
    safeLog(this._configuration.logger, level, message())
  }
}

module.exports = safeLog
module.exports.Once = Once
module.exports.address = address
module.exports.formatError = formatError
module.exports.hideCredentials = hideCredentials
module.exports.oneLine = oneLine
module.exports.quote = quote
module.exports.reason = reason
module.exports.verbose = verbose
