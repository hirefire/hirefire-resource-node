import HireFire = require("../../dist")
import Configuration = require("../../dist/configuration")
import errors = require("../../dist/errors")
import connectMiddleware = require("../../dist/middleware/connect")
import expressMiddleware = require("../../dist/middleware/express")
import koaMiddleware = require("../../dist/middleware/koa")
import fastifyMiddleware = require("../../dist/middleware/fastify")
import nextMiddleware = require("../../dist/middleware/next")
import bull = require("../../dist/macro/bull")
import bullmq = require("../../dist/macro/bullmq")
import pgBoss = require("../../dist/macro/pg_boss")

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
void errors.MissingQueueError
void errors.JobQueueLatencyUnsupportedError
void errors.MissingSamplerError
void errors.DuplicateDynoError
void errors.SampleIncompleteError
void errors.RequestError
void connectMiddleware({}, {}, () => {})
void expressMiddleware({}, {}, () => {})
const strictKoa: (
  ctx: unknown,
  next: () => Promise<unknown>,
) => Promise<unknown> = koaMiddleware
void strictKoa
void fastifyMiddleware({})
void nextMiddleware.middleware({})
const wrappedNext: nextMiddleware.NextMiddleware = nextMiddleware.withHireFire(
  (req, event) => [req, event],
)
void wrappedNext
const queues = ["default", "mailer"]
void bull.jobQueueSize(queues, { prefix: "myapp", skipWorking: true })
void bullmq.jobQueueSize(queues, { prefix: "myapp", skipWorking: true })
void pgBoss.jobQueueSize(queues, { skipWorking: true })
