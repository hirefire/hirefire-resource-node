import Env = require("../env")
import { load } from "../optional"
import { resolve as resolveConnection } from "./helpers/pg_boss_connection"
import { unpack, normalizeQueues } from "../utility"

type QueueArg = string | readonly string[]

export type Queryable = {
  query(text: string, values: any[]): PromiseLike<{ rows: any[] }>
}

export type PgBossOptions = {
  connection?: string | Queryable | undefined
  connectionOptions?: object | undefined
  schema?: string | undefined
  pool?: Queryable | undefined
}

export type PgBossSizeOptions = PgBossOptions & {
  skipWorking?: boolean | undefined
}

interface Pool extends Queryable {
  on(event: "error", listener: () => void): void
  end(): Promise<void>
}

interface Settings {
  connectionString?: unknown
  host?: unknown
  port?: unknown
  database?: unknown
}

type Handle = Settings & { options?: Settings }

type Columns = Set<string>

interface Column {
  table_name: string
  column_name: string
}

interface Conditions {
  waiting: string
  orphaned: string
  running: string
  active: string
}

type Sample = (
  client: Queryable,
  queues: string[],
  schema: string,
  columns: Columns,
) => Promise<number>

const DEFAULT_SCHEMA = "pgboss"
const SCHEMA_RE = /^[A-Za-z_][A-Za-z0-9_]*$/
const URL_SSL_RE = /[?&]ssl[a-z]*=/i
const SAMPLE_POOL_OPTIONS = {
  max: 1,
  connectionTimeoutMillis: 5000,
  idleTimeoutMillis: 1000,
  query_timeout: 5000,
}

const COLUMNS = ["blocked", "expire_in", "expire_seconds", "heartbeat_seconds"]
const PAUSED_ON = "queue.paused_on"
const COLUMNS_TTL = 60
const COLUMNS_CACHE_LIMIT = 256

const columnsCache = new Map<string, { columns: Columns; until: number }>()
const connectionIdMap = new WeakMap<object, string>()
let connectionIdSeq = 0

export async function jobQueueSize(
  ...args: QueueArg[] | [...queues: QueueArg[], options: PgBossSizeOptions]
): Promise<number> {
  const { skipWorking } = unpack<PgBossSizeOptions>(args).options
  return withConnection(args, async (client, queues, schema, columns) => {
    const { waiting, orphaned, active } = conditions(columns, schema)
    const counted = either(waiting, skipWorking ? orphaned : active)
    return queryCount(client, schema, counted, queues, "job_queue_size")
  })
}

export async function jobQueueLatency(
  ...args: QueueArg[] | [...queues: QueueArg[], options: PgBossOptions]
): Promise<number> {
  return withConnection(args, async (client, queues, schema, columns) => {
    const { waiting, orphaned } = conditions(columns, schema)
    const sql = `
      SELECT EXTRACT(EPOCH FROM (now() - start_after))::float8 AS latency
      FROM ${schema}.job
      WHERE ${buildWhere(either(waiting, orphaned), queues)}
      ORDER BY start_after ASC
      LIMIT 1
    `
    const values = queues.length ? [queues] : []
    const { rows }: { rows: { latency?: unknown }[] } = await client.query(
      sql,
      values,
    )
    return Math.max(0, Number(rows[0]?.latency ?? 0))
  })
}

export async function jobQueueWorking(
  ...args: QueueArg[] | [...queues: QueueArg[], options: PgBossOptions]
): Promise<number> {
  return withConnection(args, async (client, queues, schema, columns) =>
    queryCount(
      client,
      schema,
      conditions(columns, schema).running,
      queues,
      "job_queue_working",
    ),
  )
}

async function queryCount(
  client: Queryable,
  schema: string,
  condition: string,
  queues: string[],
  alias: string,
): Promise<number> {
  const sql = `
    SELECT COUNT(*)::bigint AS ${alias}
    FROM ${schema}.job
    WHERE ${buildWhere(condition, queues)}
  `
  const values = queues.length ? [queues] : []
  const { rows }: { rows: Record<string, unknown>[] } = await client.query(
    sql,
    values,
  )
  return Number(rows[0]![alias]) || 0
}

async function withConnection(
  args: readonly unknown[],
  fn: Sample,
): Promise<number> {
  const { queues: rawQueues, options } = unpack<PgBossOptions>(args)
  const queues = normalizeQueues(rawQueues, { allowEmpty: true })
  const schema = resolveSchema(options).toLowerCase()
  if (!SCHEMA_RE.test(schema)) {
    throw new Error(`Invalid pg-boss schema name: ${schema}`)
  }

  if (options.pool != null && !isQueryable(options.pool)) {
    throw new TypeError("pg-boss pool must be a client/Pool with .query")
  }

  const borrowed = [options.connection, options.pool].find(isQueryable)
  if (borrowed) {
    const columns = await jobColumns(
      borrowed,
      schema,
      connectionIdentity(borrowed as Handle),
    )
    return fn(borrowed, queues, schema, columns)
  }

  const connection = resolveConnection(options)
  if (typeof connection !== "string") {
    throw new TypeError(
      "pg-boss connection must be a URL string or a client/Pool with .query",
    )
  }

  const { Pool } = load("pg") as { Pool: new (options: object) => Pool }
  const userOpts = options.connectionOptions || {}
  const connectionString = connection
  const pool = new Pool({
    ...SAMPLE_POOL_OPTIONS,
    ...herokuSslDefault(connectionString),
    ...userOpts,
    connectionString,
  })
  pool.on("error", () => {})

  try {
    const columns = await jobColumns(pool, schema, connectionString)
    return await fn(pool, queues, schema, columns)
  } finally {
    try {
      await pool.end()
    } catch {}
  }
}

function resolveSchema(options: PgBossOptions): string {
  return (
    Env.clean(options.schema) ??
    Env.get("HIREFIRE_PG_BOSS_SCHEMA") ??
    DEFAULT_SCHEMA
  )
}

function herokuSslDefault(connectionString: string): object {
  const applies =
    Env.get("DYNO") &&
    !Env.get("PGSSLMODE") &&
    !URL_SSL_RE.test(connectionString)
  return applies ? { ssl: { rejectUnauthorized: false } } : {}
}

function isQueryable(value: unknown): value is Queryable {
  return (
    value != null &&
    typeof value === "object" &&
    typeof (value as Queryable).query === "function"
  )
}

function conditions(columns: Columns, schema: string): Conditions {
  const waiting = [`state < 'active'`, `start_after <= now()`]
  if (columns.has("blocked")) waiting.push(`NOT blocked`)
  const unpaused = columns.has(PAUSED_ON)
    ? `name NOT IN (SELECT name FROM ${schema}.queue WHERE paused_on IS NOT NULL)`
    : null
  if (unpaused) waiting.push(unpaused)

  const expired: string[] = []
  if (columns.has("expire_seconds")) {
    expired.push(`started_on + expire_seconds * interval '1 second' < now()`)
  } else if (columns.has("expire_in")) {
    expired.push(`started_on + expire_in < now()`)
  }
  if (columns.has("heartbeat_seconds")) {
    expired.push(
      `heartbeat_on + heartbeat_seconds * interval '1 second' < now()`,
    )
  }
  const dead = expired.join(" OR ")
  const orphaned =
    dead &&
    `(state = 'active' AND (${dead})${unpaused ? ` AND ${unpaused}` : ""})`
  const running = dead
    ? `state = 'active' AND (${dead}) IS NOT TRUE`
    : `state = 'active'`

  return {
    waiting: waiting.join(" AND "),
    orphaned,
    running,
    active:
      unpaused && orphaned ? `${orphaned} OR (${running})` : `state = 'active'`,
  }
}

function either(condition: string, other: string): string {
  return other ? `(${condition}) OR ${other}` : condition
}

function buildWhere(condition: string, queues: string[]): string {
  if (!queues.length) return condition
  return `(${condition}) AND name = ANY($1::text[])`
}

function connectionIdentity(connection: Handle): string {
  const opts = connection.options || connection
  if (typeof opts.connectionString === "string") {
    return opts.connectionString
  }
  if (typeof opts.host === "string") {
    return `${opts.host}:${opts.port || 5432}/${opts.database || ""}`
  }
  let id = connectionIdMap.get(connection)
  if (!id) {
    connectionIdSeq += 1
    id = `p${connectionIdSeq}`
    connectionIdMap.set(connection, id)
  }
  return id
}

async function jobColumns(
  client: Queryable,
  schema: string,
  connection: string,
): Promise<Columns> {
  const key = `${schema}\0${connection}`
  const cached = columnsCache.get(key)
  if (cached && Date.now() < cached.until) return cached.columns

  const { rows }: { rows: Column[] } = await client.query(
    `SELECT table_name, column_name
       FROM information_schema.columns
      WHERE table_schema = $1
        AND ((table_name = 'job' AND column_name = ANY($2::text[]))
          OR (table_name = 'queue' AND column_name = 'paused_on'))`,
    [schema, COLUMNS],
  )
  const columns: Columns = new Set(
    rows.map((row) =>
      row.table_name === "queue" ? `queue.${row.column_name}` : row.column_name,
    ),
  )
  if (columns.size > 0) {
    if (columnsCache.size >= COLUMNS_CACHE_LIMIT && !columnsCache.has(key)) {
      columnsCache.delete(columnsCache.keys().next().value!)
    }
    columnsCache.set(key, { columns, until: Date.now() + COLUMNS_TTL * 1000 })
  }
  return columns
}
