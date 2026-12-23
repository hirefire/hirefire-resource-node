const HireFire = require("../../../dist")
const { processRequestQueueTime } = require("../../../dist/middleware")

HireFire.configure((config) => {
  config.logger = null
})
setTimeout(() => {
  processRequestQueueTime(String(Date.now() - 2000))
  const from = Date.now()
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000)
  console.log(`${from} ${Date.now()}`)
  HireFire.reset()
}, 500)
