type QueueArg = string | readonly string[]
export type Queryable = {
  query(text: string, values: any[]): PromiseLike<{ rows: any[] }>
}
export type PgBossOptions = {
  connection?: string | Queryable | undefined
  connectionOptions?: object | undefined
  schema?: string | undefined
  pool?: Queryable | undefined
}
export type PgBossSizeOptions = PgBossOptions & {
  skipWorking?: boolean | undefined
}
export function jobQueueLatency(
  ...args: QueueArg[] | [...queues: QueueArg[], options: PgBossOptions]
): Promise<number>
export function jobQueueSize(
  ...args: QueueArg[] | [...queues: QueueArg[], options: PgBossSizeOptions]
): Promise<number>
export function jobQueueWorking(
  ...args: QueueArg[] | [...queues: QueueArg[], options: PgBossOptions]
): Promise<number>
export {}
