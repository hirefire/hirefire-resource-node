export type Sampler = () =>
  | number
  | bigint
  | string
  | PromiseLike<number | bigint | string>

export class JobQueue {
  private readonly _name: string
  private readonly _sampler: Sampler

  constructor(name: string, sampler: Sampler) {
    this._name = String(name)
    this._sampler = sampler
  }

  get name(): string {
    return this._name
  }

  async sample(): Promise<unknown> {
    return this._sampler()
  }
}
