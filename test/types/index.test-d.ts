import { expectError, expectType } from "tsd"
import HireFire = require("../../types")
import Configuration = require("../../types/configuration")
import expressMiddleware = require("../../types/middleware/express")
import connectMiddleware = require("../../types/middleware/connect")
import koaMiddleware = require("../../types/middleware/koa")
import fastifyMiddleware = require("../../types/middleware/fastify")
import nextMiddleware = require("../../types/middleware/next")
import bullmq = require("../../types/macro/bullmq")
import bull = require("../../types/macro/bull")
import pgBoss = require("../../types/macro/pg_boss")
import errors = require("../../types/errors")

declare const unset: string | undefined
declare const thenable: PromiseLike<number>

expectType<Configuration.Client>(HireFire)
expectError((HireFire.configuration = new Configuration()))

const configuration = HireFire.configuration

expectType<string | null>(configuration.token)
expectType<number>(Configuration.MAX_NAME_BYTES)
expectError((Configuration.MAX_NAME_BYTES = 1))
configuration.token = "token"
configuration.token = null
expectType<boolean>(configuration.dispatchThread)
configuration.dispatchThread = false
configuration.dispatchThread = null
configuration.dispatchThread = undefined
expectError((configuration.dispatchThread = "false"))
configuration.logger = { error: () => {}, warn: undefined, info: undefined }
configuration.logger = null
expectError((configuration.logger = { log: () => {} }))

expectType<typeof configuration>(
  HireFire.configure((config) => {
    expectType<void>(config.dyno("web"))
    expectType<void>(config.dyno("worker", () => 1))
    expectType<void>(config.dyno("worker", () => BigInt(1)))
    expectType<void>(config.dyno("worker", async () => BigInt(1)))
    expectType<void>(config.dyno("worker", () => "1"))
    expectType<void>(config.dyno("worker", async () => "1.5"))
    expectType<void>(config.dyno("worker", () => thenable))
  }),
)
expectType<typeof configuration>(HireFire.boot())
expectError(HireFire.configure(async () => {}))
expectType<Promise<boolean>>(HireFire.reset())

expectError(configuration.dyno())
expectError(configuration.dyno("worker"))
expectError(configuration.dyno("worker", () => null))
expectError(configuration.dyno("worker", "not-a-sampler"))
expectError(configuration.dyno("worker", 1))
expectError(configuration.service)
expectError(configuration.tracking)
expectError(HireFire.Web)
expectError(HireFire.Worker)
expectError(HireFire.Workers)

expectError(configuration.buffer)
expectError(configuration.dispatcher)
expectError(configuration.http)
expectError(configuration.httpName)
expectError(configuration.httpSource)
expectError(configuration.markHttpActive())
expectError(configuration.rqtEnabled)
expectError(configuration.rqtLiveness)
expectError(configuration.activeCpuSources())
expectError(configuration.jobQueues)
expectError(configuration.once)
expectError(configuration.resetRequestSource())
expectError(configuration.samplesRequests())
expectError(configuration.sampleRequestQueueTime(1))

expectType<errors.MissingQueueError>(new errors.MissingQueueError())
expectType<errors.JobQueueLatencyUnsupportedError>(
  new errors.JobQueueLatencyUnsupportedError("BullMQ"),
)

expectType<typeof errors.MissingSamplerError>(Configuration.MissingSamplerError)
expectType<typeof errors.DuplicateDynoError>(Configuration.DuplicateDynoError)
expectType<errors.MissingSamplerError>(new errors.MissingSamplerError("x"))
expectType<errors.DuplicateDynoError>(new errors.DuplicateDynoError("x"))
expectType<errors.SampleIncompleteError>(new errors.SampleIncompleteError("x"))
expectType<errors.RequestError>(new errors.RequestError("x"))

const next = () => {}
expectType<void>(expressMiddleware({}, {}, next))
expectError(expressMiddleware({}, {}))
expectType<void>(connectMiddleware({}, {}, next))
expectError(connectMiddleware({}, {}))
expectType<Promise<void>>(
  koaMiddleware({ request: { headers: {} } }, async () => {}),
)
expectType<Promise<void>>(
  koaMiddleware(
    { request: { headers: {} } },
    async (): Promise<unknown> => undefined,
  ),
)
expectError(koaMiddleware({ request: { headers: {} } }))
expectType<Promise<void>>(fastifyMiddleware({}))
expectType<Promise<void>>(fastifyMiddleware({}, {}))
expectError(fastifyMiddleware())
expectType<(nextRequest: any) => any>(nextMiddleware.middleware)
expectType<any>(nextMiddleware.middleware({}))
expectError(nextMiddleware.middleware())
expectType<
  (
    userMiddleware: nextMiddleware.NextMiddleware,
  ) => nextMiddleware.NextMiddleware
>(nextMiddleware.withHireFire)
expectType<nextMiddleware.NextMiddleware>(
  nextMiddleware.withHireFire((req, event) => [req, event]),
)
expectError(nextMiddleware.withHireFire("not-a-middleware"))

expectType<Promise<number>>(bullmq.jobQueueSize())
expectType<Promise<number>>(bullmq.jobQueueSize("default"))
expectType<Promise<number>>(bullmq.jobQueueSize(["default", "mailer"]))
expectType<Promise<number>>(
  bullmq.jobQueueSize(["default", "mailer"] as const, { skipWorking: true }),
)
expectType<Promise<number>>(
  bullmq.jobQueueSize("default", { connection: "redis://localhost:6379/0" }),
)
expectType<Promise<number>>(
  bullmq.jobQueueSize("default", { skipWorking: true }),
)
expectType<Promise<number>>(
  bullmq.jobQueueSize("default", {
    connection: "redis://localhost:6379/0",
    prefix: "myapp",
    skipWorking: true,
  }),
)
expectError(bullmq.jobQueueSize("default", { skipWorking: "true" }))
expectError(bullmq.jobQueueSize("default", { prefix: 123 }))
expectType<Promise<number>>(
  bullmq.jobQueueSize("default", { connection: unset, prefix: unset }),
)
expectError(bullmq.jobQueueSize({ prefix: "myapp" }, "default"))
expectError(
  bullmq.jobQueueSize("default", { prefix: "myapp" }, { skipWorking: true }),
)
expectError(bullmq.jobQueueWorking({ prefix: "myapp" }, "default"))
expectError(bullmq.jobQueueLatency({ prefix: "myapp" }, "default"))
expectType<Promise<number>>(bullmq.jobQueueWorking())
expectType<Promise<number>>(bullmq.jobQueueWorking("default"))
expectType<Promise<number>>(
  bullmq.jobQueueWorking("default", { prefix: "myapp" }),
)
expectError(bullmq.jobQueueWorking("default", { prefix: 123 }))
expectError(bullmq.jobQueueWorking("default", { skipWorking: true }))
expectType<Promise<never>>(bullmq.jobQueueLatency())
expectType<Promise<never>>(bullmq.jobQueueLatency("default"))
expectType<Promise<never>>(
  bullmq.jobQueueLatency("default", { connection: "redis://localhost:6379/0" }),
)
expectError(bullmq.jobQueueLatency(1))
expectError(bullmq.jobQueueLatency("default", { skipWorking: true }))
expectError(bullmq.queuesRequired())
expectError(bullmq.supportsPlanStrategy("jqs"))
expectError(bullmq.planOptions("jqs", {}))
expectError(bullmq.planConnectionOptions())
expectError(bullmq.beforeSampleJobQueues())
expectError(bullmq.afterSampleJobQueues())
expectError(bullmq.reinitAfterFork())
expectType<typeof errors.JobQueueLatencyUnsupportedError>(
  bullmq.JobQueueLatencyUnsupportedError,
)

expectType<Promise<number>>(bull.jobQueueSize("default"))
expectType<Promise<number>>(bull.jobQueueSize(["default", "mailer"]))
expectType<Promise<number>>(
  bull.jobQueueSize(["default", "mailer"] as const, { skipWorking: true }),
)
expectType<Promise<number>>(bull.jobQueueSize("default", { skipWorking: true }))
expectType<Promise<number>>(
  bull.jobQueueSize("default", {
    connection: "redis://localhost:6379/0",
    prefix: "myapp",
    skipWorking: true,
  }),
)
expectError(bull.jobQueueSize("default", { skipWorking: "true" }))
expectError(bull.jobQueueSize("default", { prefix: 123 }))
expectType<Promise<number>>(
  bull.jobQueueSize("default", { connection: unset, prefix: unset }),
)
expectError(bull.jobQueueSize({ prefix: "myapp" }, "default"))
expectError(
  bull.jobQueueSize("default", { prefix: "myapp" }, { skipWorking: true }),
)
expectError(bull.jobQueueWorking({ prefix: "myapp" }, "default"))
expectError(bull.jobQueueLatency({ prefix: "myapp" }, "default"))
expectType<Promise<number>>(bull.jobQueueWorking("default"))
expectType<Promise<number>>(
  bull.jobQueueWorking("default", { prefix: "myapp" }),
)
expectError(bull.jobQueueWorking("default", { prefix: 123 }))
expectError(bull.jobQueueWorking("default", { skipWorking: true }))
expectType<Promise<never>>(bull.jobQueueLatency())
expectType<Promise<never>>(bull.jobQueueLatency("default"))
expectType<Promise<never>>(
  bull.jobQueueLatency("default", { connection: "redis://localhost:6379/0" }),
)
expectError(bull.jobQueueLatency(1))
expectError(bull.jobQueueLatency("default", { skipWorking: true }))
expectError(bull.queuesRequired())
expectType<typeof errors.JobQueueLatencyUnsupportedError>(
  bull.JobQueueLatencyUnsupportedError,
)

expectType<Promise<number>>(pgBoss.jobQueueSize("default"))
expectType<Promise<number>>(pgBoss.jobQueueSize(["default", "mailer"]))
expectType<Promise<number>>(
  pgBoss.jobQueueSize(["default", "mailer"] as const, { skipWorking: true }),
)
expectType<Promise<number>>(pgBoss.jobQueueLatency(["default", "mailer"]))
expectType<Promise<number>>(pgBoss.jobQueueWorking(["default", "mailer"]))
expectType<Promise<number>>(
  pgBoss.jobQueueSize("default", { skipWorking: true }),
)
expectType<Promise<number>>(
  pgBoss.jobQueueSize("default", {
    connection: "postgres://localhost/db",
    schema: "pgboss",
    skipWorking: true,
  }),
)
expectError(pgBoss.jobQueueSize("default", { skipWorking: "true" }))
expectType<Promise<number>>(
  pgBoss.jobQueueSize("default", { connection: unset, schema: unset }),
)
expectError(pgBoss.jobQueueSize({ schema: "jobs" }, "default"))
expectError(
  pgBoss.jobQueueSize("default", { schema: "jobs" }, { skipWorking: true }),
)
expectError(pgBoss.jobQueueWorking({ schema: "jobs" }, "default"))
expectError(pgBoss.jobQueueLatency({ schema: "jobs" }, "default"))
expectType<Promise<number>>(pgBoss.jobQueueLatency("default"))
expectError(pgBoss.jobQueueLatency("default", { skipWorking: true }))
expectType<Promise<number>>(pgBoss.jobQueueWorking("default"))
expectError(pgBoss.jobQueueWorking("default", { skipWorking: true }))
expectType<Promise<number>>(
  pgBoss.jobQueueWorking("default", { connection: "postgres://localhost/db" }),
)
expectType<Promise<number>>(
  pgBoss.jobQueueSize("default", {
    connection: { query: async () => ({ rows: [] }) },
  }),
)
expectType<Promise<number>>(
  pgBoss.jobQueueSize("default", {
    pool: { query: async () => ({ rows: [] }) },
  }),
)
expectError(
  pgBoss.jobQueueSize("default", {
    connection: { query: () => Promise.resolve() },
  }),
)
expectError(pgBoss.jobQueueSize("default", { pool: { query: async () => [] } }))
expectError(
  pgBoss.jobQueueSize("default", { connection: { host: "127.0.0.1" } }),
)
expectError(pgBoss.jobQueueSize("default", { pool: { host: "127.0.0.1" } }))
expectError(pgBoss.queuesRequired())

expectError(bullmq.jobQueueSize(1))
expectError(bull.jobQueueSize({ not: "a-queue" }))
