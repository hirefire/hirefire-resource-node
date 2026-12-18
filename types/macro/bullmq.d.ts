type QueueArg = string | readonly string[]
export type BullMQOptions = {
  connection?: string | object
  connectionOptions?: object
  prefix?: string
}
export type BullMQSizeOptions = BullMQOptions & {
  skipWorking?: boolean
}
export function jobQueueLatency(...queues: QueueArg[]): Promise<never>
export function jobQueueLatency(
  ...queuesAndOptions: (QueueArg | BullMQOptions)[]
): Promise<never>
export function jobQueueSize(...queues: QueueArg[]): Promise<number>
export function jobQueueSize(
  ...queuesAndOptions: (QueueArg | BullMQSizeOptions)[]
): Promise<number>
export function jobQueueWorking(...queues: QueueArg[]): Promise<number>
export function jobQueueWorking(
  ...queuesAndOptions: (QueueArg | BullMQOptions)[]
): Promise<number>
import { JobQueueLatencyUnsupportedError } from "../errors"
export { JobQueueLatencyUnsupportedError }
