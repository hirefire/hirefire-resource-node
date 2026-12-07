type QueueArg = string | readonly string[]
export type Queryable = {
  query: (...args: any[]) => any
}
export type PgBossOptions = {
  connection?: string | Queryable
  connectionOptions?: object
  schema?: string
  pool?: Queryable
}
export type PgBossSizeOptions = PgBossOptions & {
  skipWorking?: boolean
}
export function jobQueueLatency(...queues: QueueArg[]): Promise<number>
export function jobQueueLatency(
  ...queuesAndOptions: (QueueArg | PgBossOptions)[]
): Promise<number>
export function jobQueueSize(...queues: QueueArg[]): Promise<number>
export function jobQueueSize(
  ...queuesAndOptions: (QueueArg | PgBossSizeOptions)[]
): Promise<number>
export function jobQueueWorking(...queues: QueueArg[]): Promise<number>
export function jobQueueWorking(
  ...queuesAndOptions: (QueueArg | PgBossOptions)[]
): Promise<number>
