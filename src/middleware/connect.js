const { processHeaders } = require("../middleware")

function HireFireMiddlewareConnect(req, res, next) {
  processHeaders(req)
  next()
}

module.exports = HireFireMiddlewareConnect
