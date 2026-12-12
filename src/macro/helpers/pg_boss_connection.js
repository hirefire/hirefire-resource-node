const Env = require("../../env")
const { address } = require("../../log")

const DEFAULT_URL = "postgres://postgres:postgres@127.0.0.1:5432/postgres"

function resolve(options) {
  const given =
    typeof options.connection === "string"
      ? Env.clean(options.connection)
      : options.connection
  if (given != null) {
    return given
  }
  return (
    Env.get("HIREFIRE_PG_BOSS_URL") ?? Env.get("DATABASE_URL") ?? DEFAULT_URL
  )
}

function source(options = {}) {
  const connection = resolve(options)
  return typeof connection === "string" ? address(connection) : null
}

module.exports = { resolve, source }
