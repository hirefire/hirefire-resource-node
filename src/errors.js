class MissingQueueError extends Error {
  constructor(
    message = "No queue was specified. Please specify at least one queue.",
  ) {
    super(message)
    this.name = "MissingQueueError"
  }
}

class JobQueueLatencyUnsupportedError extends Error {
  constructor(name) {
    super(`${name} currently does not support job queue latency measurements.`)
    this.name = "JobQueueLatencyUnsupportedError"
  }
}

class MissingSamplerError extends Error {
  constructor(message) {
    super(message)
    this.name = "MissingSamplerError"
  }
}

class DuplicateDynoError extends Error {
  constructor(message) {
    super(message)
    this.name = "DuplicateDynoError"
  }
}

class SampleIncompleteError extends Error {
  constructor(message) {
    super(message)
    this.name = "SampleIncompleteError"
  }
}

class RequestError extends Error {
  constructor(message) {
    super(message)
    this.name = "RequestError"
  }
}

module.exports = {
  MissingQueueError,
  JobQueueLatencyUnsupportedError,
  MissingSamplerError,
  DuplicateDynoError,
  SampleIncompleteError,
  RequestError,
}
