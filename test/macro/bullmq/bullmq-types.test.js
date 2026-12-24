const { compile } = require("../../types/compile")

test("the macros take the connections of a TypeScript app", () => {
  expect(
    compile(
      `
        import HireFire from "hirefire-resource"
        import {
          jobQueueSize,
          jobQueueWorking,
        } from "hirefire-resource/macro/bullmq"
        import { Queue, type ConnectionOptions, type RedisOptions } from "bullmq"
        import { Redis } from "ioredis"

        const url = process.env.REDIS_URL
        const options: RedisOptions = { host: "127.0.0.1", port: 6379 }
        const connection: ConnectionOptions = options
        const queue = new Queue("default", { connection })
        const redis = new Redis("redis://127.0.0.1:6379/0")

        HireFire.configure((config) => {
          config.dyno("url", () => jobQueueSize("default", { connection: url }))
          config.dyno("options", () =>
            jobQueueSize("default", { connection: options, skipWorking: true }),
          )
          config.dyno("queue", () =>
            jobQueueSize(queue.name, { connection: queue.opts.connection }),
          )
          config.dyno("client", () =>
            jobQueueWorking(["default", "mailer"], { connection: redis }),
          )
          // @ts-expect-error
          config.dyno("null", async () => null)
        })

        // @ts-expect-error
        export const port: RedisOptions = { port: "6379" }
        // @ts-expect-error
        export const client: Redis = { host: "127.0.0.1" }
      `,
      { types: ["node"] },
    ),
  ).toEqual([])
}, 60_000)
