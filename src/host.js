const cluster = require("cluster")
const {
  BroadcastChannel,
  isMainThread,
  threadId,
  getEnvironmentData,
  setEnvironmentData,
} = require("worker_threads")

const KEY = "hirefire-resource"
const HOST_KEY = Symbol.for("hirefire-resource:host")

function createHost() {
  const owner = getEnvironmentData(KEY)
  let clientAbove = owner !== undefined && owner !== threadId
  if (!clientAbove) setEnvironmentData(KEY, threadId)

  let channel = null
  const handOvers = new Set()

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
      for (const callback of handOvers) callback()
      handOvers.clear()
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
    if (mayHandOver()) handOvers.add(callback)
  }

  return { startsAtBoot, mayHandOver, onHandOver }
}

module.exports = globalThis[HOST_KEY] ??= createHost()
