const cluster = require("cluster")
const {
  BroadcastChannel,
  isMainThread,
  threadId,
  getEnvironmentData,
  setEnvironmentData,
} = require("worker_threads")

const KEY = "hirefire-resource"
const owner = getEnvironmentData(KEY)
let clientAbove = owner !== undefined && owner !== threadId
setEnvironmentData(KEY, threadId)

let channel = null
let handOver = () => {}

function open(listener) {
  try {
    channel = new BroadcastChannel(KEY)
    channel.onmessage = ({ data }) => listener(data)
    channel.unref()
  } catch {}
}

if (isMainThread) {
  open((data) => {
    if (data === "ask") channel.postMessage("above")
  })
  channel?.postMessage("above")
} else if (!clientAbove) {
  open((data) => {
    if (data !== "above") return
    clientAbove = true
    channel.close()
    channel = null
    handOver()
  })
  channel?.postMessage("ask")
}

function startsAtBoot() {
  const forked = cluster.isPrimary && Object.keys(cluster.workers).length > 0
  return !clientAbove && !forked
}

function mayHandOver() {
  return !isMainThread && channel !== null
}

function onHandOver(callback) {
  handOver = callback
}

module.exports = { startsAtBoot, mayHandOver, onHandOver }
