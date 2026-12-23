const { Worker, isMainThread } = require("worker_threads")

if (isMainThread) new Worker(__filename)

const HireFire = require("../../../dist")
HireFire.configure((config) => {
  config.logger = null
  config.dyno("worker", () => 3)
})
setTimeout(() => {}, 3000)
