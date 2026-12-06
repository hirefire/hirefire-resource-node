const cluster = require("cluster")
const HireFire = require("./hirefire")
const Host = require("./host")
const VERSION = require("./version")

const key = Symbol.for(`hirefire-resource@${VERSION}`)

if (!globalThis[key]) {
  const instance = new HireFire()
  cluster.on("fork", () => instance._handOver())
  Host.onHandOver(() => instance._handOver())
  globalThis[key] = instance
}

module.exports = globalThis[key]
