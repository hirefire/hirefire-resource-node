type QueueArg = string | readonly string[]
export type BullOptions = {
  connection?: string | object | undefined
  connectionOptions?: object | undefined
  prefix?: string | undefined
}
export type BullSizeOptions = BullOptions & {
  skipWorking?: boolean | undefined
}
export function jobQueueLatency(
  ...args: QueueArg[] | [...queues: QueueArg[], options: BullOptions]
): Promise<never>
export function jobQueueSize(
  ...args: QueueArg[] | [...queues: QueueArg[], options: BullSizeOptions]
): Promise<number>
export function jobQueueWorking(
  ...args: QueueArg[] | [...queues: QueueArg[], options: BullOptions]
): Promise<number>
import { JobQueueLatencyUnsupportedError } from "../errors"
export { JobQueueLatencyUnsupportedError }
