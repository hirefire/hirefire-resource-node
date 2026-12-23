import type { MetricsBuffer } from "../buffer"
import { RQT } from "../strategy"

export class HTTP {
  private readonly _name: string
  private readonly _buffer: MetricsBuffer

  constructor(name: string, buffer: MetricsBuffer) {
    this._name = String(name)
    this._buffer = buffer
  }

  get name(): string {
    return this._name
  }

  sample(requestQueueTime: number): void {
    this._buffer.sample(this._name, RQT, requestQueueTime)
  }
}
