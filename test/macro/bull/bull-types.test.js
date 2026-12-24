const { compile } = require("../../types/compile")

test("the macros take the connections of a TypeScript app", () => {
  expect(
    compile(
      `
        import HireFire from "hirefire-resource"
        import {
          jobQueueSize,
          jobQueueWorking,
        } from "hirefire-resource/macro/bull"
        import Queue from "bull"
        import type { QueueOptions } from "bull"

        const url = process.env.REDIS_URL
        const options: QueueOptions = { redis: { host: "127.0.0.1", port: 6379 } }
        const queue = new Queue("default", options)

        HireFire.configure((config) => {
          config.dyno("url", () => jobQueueSize("default", { connection: url }))
          config.dyno("options", () =>
            jobQueueSize("default", {
              connection: options.redis,
              skipWorking: true,
            }),
          )
          config.dyno("client", () =>
            jobQueueWorking(["default", "mailer"], { connection: queue.client }),
          )
          // @ts-expect-error
          config.dyno("null", async () => null)
        })

        // @ts-expect-error
        export const port: QueueOptions = { redis: { port: "6379" } }
        // @ts-expect-error
        export const client: typeof queue.client = { host: "127.0.0.1" }
      `,
      { types: ["node"] },
    ),
  ).toEqual([])
}, 60_000)
