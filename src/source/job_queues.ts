import type { JobQueue } from "./job_queue"

export class JobQueues {
  private readonly _jobQueues: JobQueue[]

  constructor() {
    this._jobQueues = []
  }

  add(jobQueue: JobQueue): void {
    this._jobQueues.push(jobQueue)
  }

  any(): boolean {
    return this._jobQueues.length > 0
  }

  findByName(name: string): JobQueue | null {
    const needle = String(name).toLowerCase()
    return (
      this._jobQueues.find(
        (jobQueue) => jobQueue.name.toLowerCase() === needle,
      ) || null
    )
  }

  [Symbol.iterator](): IterableIterator<JobQueue> {
    return this._jobQueues[Symbol.iterator]()
  }
}
