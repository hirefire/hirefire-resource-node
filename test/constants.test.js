const { MetricsBuffer } = require("../dist/buffer")
const { Client } = require("../dist/client")
const { Dispatcher } = require("../dist/dispatcher")
const { FailureLog } = require("../dist/dispatcher/failure_log")
const { Loop } = require("../dist/dispatcher/loop")
const Payload = require("../dist/dispatcher/payload")
const { Sender } = require("../dist/dispatcher/sender")
const { Session } = require("../dist/dispatcher/session")
const { Thread } = require("../dist/dispatcher/thread")
const { Identity } = require("../dist/identity")
const { Lease } = require("../dist/lease")
const { Once } = require("../dist/log")
const { Plan } = require("../dist/plan")
const { Usage } = require("../dist/source/cpu/usage")
const Strategy = require("../dist/strategy")

describe("constants", () => {
  test("the limits and defaults have the values the specification gives", () => {
    expect({
      "MetricsBuffer.SAMPLE_COUNT_LIMIT": MetricsBuffer.SAMPLE_COUNT_LIMIT,
      "Client.TIMEOUT": Client.TIMEOUT,
      "Client.MAX_BODY_BYTES": Client.MAX_BODY_BYTES,
      "Dispatcher.JOIN_TIMEOUT": Dispatcher.JOIN_TIMEOUT,
      "FailureLog.INTERVAL": FailureLog.INTERVAL,
      "Loop.TICK": Loop.TICK,
      "Payload.RQT_BACKFILL_LIMIT": Payload.RQT_BACKFILL_LIMIT,
      "Payload.METRIC_VALUE_LIMIT": Payload.METRIC_VALUE_LIMIT,
      "Sender.PAYLOAD_SIZE_LIMIT": Sender.PAYLOAD_SIZE_LIMIT,
      "Sender.DEFAULT_DISPATCH_FREQUENCY": Sender.DEFAULT_DISPATCH_FREQUENCY,
      "Sender.MAX_DISPATCH_FREQUENCY": Sender.MAX_DISPATCH_FREQUENCY,
      "Sender.BACKOFF_DOUBLINGS": Sender.BACKOFF_DOUBLINGS,
      "Session.SAMPLE_ROUND_LIMIT": Session.SAMPLE_ROUND_LIMIT,
      "Session.PREFORK_WAIT": Session.PREFORK_WAIT,
      "Thread.SHIP_INTERVAL": Thread.SHIP_INTERVAL,
      "Thread.STOP_SLACK": Thread.STOP_SLACK,
      "Identity.MAX_NAME_BYTES": Identity.MAX_NAME_BYTES,
      "Lease.TTL_BOUNDS": Lease.TTL_BOUNDS,
      "Lease.DROP_WAIT": Lease.DROP_WAIT,
      "Lease.SAMPLE_FREQUENCY_BOUNDS": Lease.SAMPLE_FREQUENCY_BOUNDS,
      "Lease.MAX_JOB_QUEUES": Lease.MAX_JOB_QUEUES,
      "Once.LIMIT": Once.LIMIT,
      "Plan.MAX_QUEUES": Plan.MAX_QUEUES,
      "Plan.MAX_QUEUE_NAME_BYTES": Plan.MAX_QUEUE_NAME_BYTES,
      "Usage paths": [
        Usage.CGROUP_V2_USAGE,
        Usage.CGROUP_V1_USAGE,
        Usage.CGROUP_V2_QUOTA,
        Usage.CGROUP_V1_QUOTA,
        Usage.CGROUP_V1_PERIOD,
        Usage.CEDAR_MEMORY_LIMIT,
        Usage.PROC_DIR,
      ],
      "Usage.CLOCK_TICKS": Usage.CLOCK_TICKS,
      "Usage.CEDAR_SHARED_ENTITLEMENTS": Usage.CEDAR_SHARED_ENTITLEMENTS,
      "Strategy names": [
        Strategy.RQT,
        Strategy.JQL,
        Strategy.JQS,
        Strategy.CPU,
        Strategy.WRK,
      ],
    }).toEqual({
      "MetricsBuffer.SAMPLE_COUNT_LIMIT": 1_000_000,
      "Client.TIMEOUT": 5,
      "Client.MAX_BODY_BYTES": 131_072,
      "Dispatcher.JOIN_TIMEOUT": 5,
      "FailureLog.INTERVAL": 60,
      "Loop.TICK": 1,
      "Payload.RQT_BACKFILL_LIMIT": 60,
      "Payload.METRIC_VALUE_LIMIT": 1e15,
      "Sender.PAYLOAD_SIZE_LIMIT": 131_072,
      "Sender.DEFAULT_DISPATCH_FREQUENCY": 1,
      "Sender.MAX_DISPATCH_FREQUENCY": 30,
      "Sender.BACKOFF_DOUBLINGS": 5,
      "Session.SAMPLE_ROUND_LIMIT": 60,
      "Session.PREFORK_WAIT": 1,
      "Thread.SHIP_INTERVAL": 100,
      "Thread.STOP_SLACK": 6,
      "Identity.MAX_NAME_BYTES": 128,
      "Lease.TTL_BOUNDS": [5, 3600],
      "Lease.DROP_WAIT": 60,
      "Lease.SAMPLE_FREQUENCY_BOUNDS": [1, 3600],
      "Lease.MAX_JOB_QUEUES": 256,
      "Once.LIMIT": 256,
      "Plan.MAX_QUEUES": 64,
      "Plan.MAX_QUEUE_NAME_BYTES": 128,
      "Usage paths": [
        "/sys/fs/cgroup/cpu.stat",
        "/sys/fs/cgroup/cpuacct/cpuacct.usage",
        "/sys/fs/cgroup/cpu.max",
        "/sys/fs/cgroup/cpu/cpu.cfs_quota_us",
        "/sys/fs/cgroup/cpu/cpu.cfs_period_us",
        "/sys/fs/cgroup/memory/memory.limit_in_bytes",
        "/proc",
      ],
      "Usage.CLOCK_TICKS": 100,
      "Usage.CEDAR_SHARED_ENTITLEMENTS": {
        536870912: 1.0,
        1073741824: 2.0,
      },
      "Strategy names": ["rqt", "jql", "jqs", "cpu", "wrk"],
    })
  })
})
