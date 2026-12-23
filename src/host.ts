import type { Cluster } from "cluster"
import {
  BroadcastChannel,
  isMainThread,
  threadId,
  getEnvironmentData,
  setEnvironmentData,
} from "worker_threads"

const cluster: Cluster = require("cluster")

const KEY = "hirefire-resource"
const HOST_KEY = Symbol.for("hirefire-resource:host")

export interface Host {
  startsAtBoot(): boolean
  mayHandOver(): boolean
  onHandOver(callback: () => void): void
}

type Shared = typeof globalThis & { [HOST_KEY]?: Host }

function createHost(): Host {
  const owner = getEnvironmentData(KEY)
  let clientAbove = owner !== undefined && owner !== threadId
  if (!clientAbove) setEnvironmentData(KEY, threadId)

  let channel = null as BroadcastChannel | null
  const handOvers = new Set<() => void>()

  function open(listener: (data: unknown) => void): void {
    try {
      channel = new BroadcastChannel(KEY)
      channel.onmessage = ({ data }: { data: unknown }) => listener(data)
      channel.unref()
    } catch {}
  }

  if (isMainThread) {
    open((data) => {
      if (data === "ask") channel!.postMessage("above")
    })
    channel?.postMessage("above")
  } else if (!clientAbove) {
    open((data) => {
      if (data !== "above") return
      clientAbove = true
      channel!.close()
      channel = null
      for (const callback of handOvers) callback()
      handOvers.clear()
    })
    channel?.postMessage("ask")
  }

  function startsAtBoot(): boolean {
    const forked = cluster.isPrimary && Object.keys(cluster.workers!).length > 0
    return !clientAbove && !forked
  }

  function mayHandOver(): boolean {
    return !isMainThread && channel !== null
  }

  function onHandOver(callback: () => void): void {
    if (mayHandOver()) handOvers.add(callback)
  }

  return { startsAtBoot, mayHandOver, onHandOver }
}

export const Host = ((globalThis as Shared)[HOST_KEY] ??= createHost())
