import Env = require("./env")
import { MissingQueueError } from "./errors"

export function unpack<Options extends object>(
  args: readonly unknown[],
): { queues: unknown[]; options: Partial<Options> } {
  const lastArg = args[args.length - 1]
  let queues: unknown[] = []
  let options: Partial<Options> = {}

  if (
    typeof lastArg === "object" &&
    lastArg !== null &&
    !Array.isArray(lastArg)
  ) {
    queues = args.slice(0, -1)
    options = lastArg as Partial<Options>
  } else {
    queues = args as unknown[]
  }

  queues = queues.flat()

  return { queues, options }
}

export function normalizeQueues(
  queues: unknown[],
  { allowEmpty }: { allowEmpty: boolean },
): string[] {
  const names = new Set<string>()
  for (const queue of queues) {
    const name = Env.clean(queue)
    if (name) names.add(name)
  }
  if (names.size > 0) {
    return Array.from(names)
  }
  if (allowEmpty) {
    return []
  }
  throw new MissingQueueError()
}
