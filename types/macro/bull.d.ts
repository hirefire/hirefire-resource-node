type QueueArg = string | readonly string[]
export type BullOptions = {
  connection?: string | object
  connectionOptions?: object
  prefix?: string
}
export type BullSizeOptions = BullOptions & {
  skipWorking?: boolean
}
export function jobQueueLatency(...queues: QueueArg[]): Promise<never>
export function jobQueueLatency(
  ...queuesAndOptions: (QueueArg | BullOptions)[]
): Promise<never>
export function jobQueueSize(...queues: QueueArg[]): Promise<number>
export function jobQueueSize(
  ...queuesAndOptions: (QueueArg | BullSizeOptions)[]
): Promise<number>
export function jobQueueWorking(...queues: QueueArg[]): Promise<number>
export function jobQueueWorking(
  ...queuesAndOptions: (QueueArg | BullOptions)[]
): Promise<number>
import { JobQueueLatencyUnsupportedError } from "../errors"
export { JobQueueLatencyUnsupportedError }
