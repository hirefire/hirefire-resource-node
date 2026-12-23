import { processHeaders } from "../middleware"

function HireFireMiddlewareConnect(req: any, res: any, next: () => void): void {
  processHeaders(req)
  next()
}

export = HireFireMiddlewareConnect
