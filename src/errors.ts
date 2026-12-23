export class MissingQueueError extends Error {
  constructor(
    message = "No queue was specified. Please specify at least one queue.",
  ) {
    super(message)
    this.name = "MissingQueueError"
  }
}

export class JobQueueLatencyUnsupportedError extends Error {
  constructor(name: string) {
    super(`${name} currently does not support job queue latency measurements.`)
    this.name = "JobQueueLatencyUnsupportedError"
  }
}

export class MissingSamplerError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "MissingSamplerError"
  }
}

export class DuplicateDynoError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "DuplicateDynoError"
  }
}

export class SampleIncompleteError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "SampleIncompleteError"
  }
}

export class RequestError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "RequestError"
  }
}
