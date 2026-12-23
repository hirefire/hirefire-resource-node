type QueueArg = string | readonly string[]
export type BullMQOptions = {
  connection?: string | object | undefined
  connectionOptions?: object | undefined
  prefix?: string | undefined
}
export type BullMQSizeOptions = BullMQOptions & {
  skipWorking?: boolean | undefined
}
export function jobQueueLatency(
  ...args: QueueArg[] | [...queues: QueueArg[], options: BullMQOptions]
): Promise<never>
export function jobQueueSize(
  ...args: QueueArg[] | [...queues: QueueArg[], options: BullMQSizeOptions]
): Promise<number>
export function jobQueueWorking(
  ...args: QueueArg[] | [...queues: QueueArg[], options: BullMQOptions]
): Promise<number>
import { JobQueueLatencyUnsupportedError } from "../errors"
export { JobQueueLatencyUnsupportedError }
