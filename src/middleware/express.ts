import { processHeaders } from "../middleware"

function HireFireMiddlewareExpress(req: any, res: any, next: () => void): void {
  processHeaders(req)
  next()
}

export = HireFireMiddlewareExpress
