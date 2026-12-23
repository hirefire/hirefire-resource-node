export const RQT = "rqt"
export const JQL = "jql"
export const JQS = "jqs"
export const CPU = "cpu"
export const WRK = "wrk"

export function rqt(strategy: string): boolean {
  return String(strategy) === RQT
}
