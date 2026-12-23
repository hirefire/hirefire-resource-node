import { processHeaders } from "../middleware"

async function HireFireMiddlewareKoa(
  ctx: any,
  next: () => Promise<any>,
): Promise<void> {
  processHeaders(ctx)
  await next()
}

export = HireFireMiddlewareKoa
