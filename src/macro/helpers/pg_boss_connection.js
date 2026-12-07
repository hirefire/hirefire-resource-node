const { address } = require("../../log")
const { presence } = require("../../utility")

const DEFAULT_URL = "postgres://postgres:postgres@127.0.0.1:5432/postgres"

function resolve(options) {
  const given =
    typeof options.connection === "string"
      ? presence(options.connection)
      : options.connection
  if (given != null) {
    return given
  }
  return (
    presence(process.env.HIREFIRE_PG_BOSS_URL) ??
    presence(process.env.DATABASE_URL) ??
    DEFAULT_URL
  )
}

function source(options = {}) {
  const connection = resolve(options)
  return typeof connection === "string" ? address(connection) : null
}

module.exports = { resolve, source }
