const { parentPort, workerData } = require("worker_threads")
const Context = require("./context")
const Loop = require("../loop")
const Sender = require("../sender")
const VERSION = require("../../version")

function serve(port, { hold = 0 } = {}) {
  const context = new Context(port)
  const sender = new Sender(context, () => context.tracing)
  const loop = new Loop(context)
  const readyAt = hold > 0 ? performance.now() + hold * 1000 : null
  let running = null
  let stopping = false

  async function run() {
    if (readyAt !== null) {
      const remaining = (readyAt - performance.now()) / 1000
      if (remaining > 0) await loop.pause(remaining)
    }
    await loop.cycle(() => sender.report())
  }

  async function stop(seconds) {
    if (stopping) return
    stopping = true
    loop.halt()
    sender.halt()
    try {
      if (!running || (await Loop.join(running, seconds))) {
        await sender.finish()
      } else {
        context.logger.warn(
          "[HireFire] The dispatch loop did not stop within " +
            `${seconds} seconds. The final flush is skipped.`,
        )
      }
    } finally {
      try {
        port.postMessage({ type: "stopped" })
      } catch {}
    }
  }

  port.on("message", (message) => {
    if (message.type === "tick") {
      context.absorb(message)
      if (!stopping) running ??= run()
    } else if (message.type === "trace") {
      sender.trace(message.trace)
    } else {
      stop(message.seconds).catch(() => {})
    }
  })
}

/* istanbul ignore next */
if (parentPort && workerData?.version === VERSION) serve(parentPort, workerData)

module.exports = { serve }
