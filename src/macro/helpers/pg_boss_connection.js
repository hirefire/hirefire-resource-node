const { address } = require("../../log")
const { presence } = require("../../utility")

const DEFAULT_URL = "postgres://postgres:postgres@127.0.0.1:5432/postgres"

function resolve(options) {
  if (options.connection != null && options.connection !== "") {
    return options.connection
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
