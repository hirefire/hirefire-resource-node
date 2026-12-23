import { processHeaders } from "../middleware"

async function HireFireMiddlewareFastify(
  fastify: any,
  options?: any,
): Promise<void> {
  fastify.addHook("onRequest", async (request: any, reply: any) => {
    processHeaders(request)
  })
}

;(HireFireMiddlewareFastify as unknown as Record<symbol, boolean>)[
  Symbol.for("skip-override")
] = true

export = HireFireMiddlewareFastify
