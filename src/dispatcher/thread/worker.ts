import type { MessagePort } from "worker_threads"
import type { FromThread, ToThread } from "./context"
import { parentPort, workerData } from "worker_threads"
import { Context } from "./context"
import { Loop } from "../loop"
import { Sender } from "../sender"
import { VERSION } from "../../version"

export function serve(
  port: MessagePort,
  { hold = 0 }: { hold?: number } = {},
): void {
  const context = new Context(port)
  const sender = new Sender(context, () => context.tracing)
  const loop = new Loop(context)
  const readyAt = hold > 0 ? performance.now() + hold * 1000 : null
  let running: Promise<void> | null = null
  let stopping = false

  async function run(): Promise<void> {
    if (readyAt !== null) {
      const remaining = (readyAt - performance.now()) / 1000
      if (remaining > 0) await loop.pause(remaining)
    }
    await loop.cycle(() => sender.report())
  }

  async function stop(seconds: number): Promise<void> {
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
        port.postMessage({ type: "stopped" } satisfies FromThread)
      } catch {}
    }
  }

  port.on("message", (message: ToThread) => {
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
