import { AsyncLocalStorage } from "async_hooks"

export const sampleRound = new AsyncLocalStorage<
  Map<string, Promise<string[]>>
>()
