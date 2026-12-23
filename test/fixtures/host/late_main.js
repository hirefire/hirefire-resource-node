const {
  Worker,
  isMainThread,
  parentPort,
  workerData,
} = require("worker_threads")

const mode = isMainThread ? process.argv[2] : workerData

function boot() {
  if (mode === "nochannel") {
    require("worker_threads").BroadcastChannel = function () {
      throw new Error("no channel")
    }
  }
  const HireFire = require("../../../dist")
  HireFire.configure((config) => {
    config.logger = null
  })
  return HireFire
}

function running(HireFire) {
  return Boolean(HireFire.configuration._dispatcher?.running())
}

if (isMainThread) {
  let HireFire = null
  const thread = new Worker(__filename, { workerData: mode })
  thread.on("message", (message) => {
    if ("booted" in message) {
      console.log(`thread booted ${message.booted}`)
      HireFire = boot()
      console.log(`main booted ${running(HireFire)}`)
      thread.postMessage("check")
    } else {
      console.log(`thread running ${message.running}`)
    }
  })
  thread.on("exit", () => HireFire.reset())
} else {
  const HireFire = boot()
  if (mode === "serves") {
    const { processRequestQueueTime } = require("../../../dist/middleware")
    processRequestQueueTime(String(Date.now()))
  }
  parentPort.postMessage({ booted: running(HireFire) })
  parentPort.once("message", async () => {
    const until = Date.now() + 2000
    while (running(HireFire) && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    parentPort.postMessage({ running: running(HireFire) })
    await HireFire.reset()
    parentPort.close()
  })
}
