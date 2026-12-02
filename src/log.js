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

function formatError(error) {
  try {
    return String(error)
      .replace(/(:\/\/)[^\s]*@/g, "$1***@")
      .replace(/(?! )[\p{C}\p{Z}]/gu, escape)
  } catch {
    return `an error that cannot be shown (${typeof error})`
  }
}

function verbose() {
  const value = String(process.env.HIREFIRE_VERBOSE ?? "").toLowerCase()
  return value !== "" && !["0", "false", "no"].includes(value)
}

function safeLog(logger, level, message) {
  try {
    logger?.[level]?.(message)
  } catch {}
}

module.exports = safeLog
module.exports.formatError = formatError
module.exports.verbose = verbose
