import Env = require("../../env")
import { address } from "../../log"

interface ConnectionSource {
  connection?: unknown
}

const DEFAULT_URL = "postgres://postgres:postgres@127.0.0.1:5432/postgres"

export function resolve(options: ConnectionSource): unknown {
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

export function source(options: ConnectionSource = {}): string | null {
  const connection = resolve(options)
  return typeof connection === "string" ? address(connection) : null
}
