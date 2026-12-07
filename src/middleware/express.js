const { processHeaders } = require("../middleware")

function HireFireMiddlewareExpress(req, res, next) {
  processHeaders(req)
  next()
}

module.exports = HireFireMiddlewareExpress
