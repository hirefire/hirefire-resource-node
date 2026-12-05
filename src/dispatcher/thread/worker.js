const { parentPort, workerData } = require("worker_threads")
const Context = require("./context")
const Loop = require("../loop")
const Sender = require("../sender")
const VERSION = require("../../version")

function serve(port, { hold = 0 } = {}) {
  const context = new Context(port)
  const sender = new Sender(context, () => context.tracing)
  const loop = new Loop(context)
  let running = null

  async function run() {
    if (hold > 0) await loop.pause(hold)
    await loop.cycle(() => sender.report())
  }

  async function stop(seconds) {
    loop.halt()
    try {
      if (await Loop.join(running, seconds)) {
        await sender.finish()
      } else {
        context.logger.warn(
          "[HireFire] The dispatch loop did not stop within " +
            `${seconds} seconds. The final flush is skipped.`,
        )
      }
    } finally {
      port.postMessage({ type: "stopped" })
    }
  }

  port.on("message", (message) => {
    if (message.type === "tick") {
      context.absorb(message)
      running ??= run()
    } else if (message.type === "trace") {
      sender.trace(message.trace)
    } else {
      stop(message.seconds)
    }
  })
}

/* istanbul ignore next */
if (parentPort && workerData?.version === VERSION) serve(parentPort, workerData)

module.exports = { serve }
