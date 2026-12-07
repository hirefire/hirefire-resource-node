const { processHeaders } = require("../middleware")

async function HireFireMiddlewareKoa(ctx, next) {
  processHeaders(ctx)
  await next()
}

module.exports = HireFireMiddlewareKoa
