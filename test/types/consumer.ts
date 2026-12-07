import HireFire = require("../../types")
import Configuration = require("../../types/configuration")
import errors = require("../../types/errors")
import koaMiddleware = require("../../types/middleware/koa")
import fastifyMiddleware = require("../../types/middleware/fastify")
import bull = require("../../types/macro/bull")
import bullmq = require("../../types/macro/bullmq")
import pgBoss = require("../../types/macro/pg_boss")

const configuration = HireFire.configure((config) => {
  config.token = "token"
  config.dispatchThread = false
  config.logger = { info() {}, warn() {}, error() {} }
  config.dyno("worker", async () => 1)
})
const token: string | null = configuration.token
void token
const dispatchThread: boolean = configuration.dispatchThread
void dispatchThread
void HireFire.boot()
void HireFire.reset()
void Configuration.MAX_NAME_BYTES
void Configuration.MissingSamplerError
void Configuration.DuplicateDynoError
void errors.jobQueueLatencyUnsupported
void errors.MissingQueueError
void errors.JobQueueLatencyUnsupportedError
const strictKoa: (
  ctx: unknown,
  next: () => Promise<unknown>,
) => Promise<unknown> = koaMiddleware
void strictKoa
void fastifyMiddleware({})
const queues = ["default", "mailer"]
void bull.jobQueueSize(queues, { skipWorking: true })
void bullmq.jobQueueSize(queues, { skipWorking: true })
void pgBoss.jobQueueSize(queues, { skipWorking: true })
