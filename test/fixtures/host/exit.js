const HireFire = require("../../../dist")
const { processRequestQueueTime } = require("../../../dist/middleware")

HireFire.configure((config) => {
  config.logger = null
  config.dyno("worker", () => 3)
})
processRequestQueueTime(String(Date.now()))
setTimeout(() => {}, 3000)
