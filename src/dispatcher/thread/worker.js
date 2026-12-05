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

  // The thread holds its first pass as long as the dispatch loop of the main
  // side does, so that a fork in that time ends the thread before it sends.
  async function run() {
    if (hold > 0) await loop.pause(hold)
    await loop.cycle(() => sender.report())
  }

  // The main side posts a tick before its stop, so the loop runs by then, and
  // it ends the thread once it has the answer, which takes along whatever the
  // loop still holds.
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

// Only a real Worker runs this line, and coverage does not reach into one. The
// tests that start a real Worker run it.
/* istanbul ignore next */
if (parentPort && workerData?.version === VERSION) serve(parentPort, workerData)

module.exports = { serve }
