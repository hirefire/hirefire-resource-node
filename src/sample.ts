import { hideCredentials, quote } from "./log"

const TEXT = /^[ \t\r\n]*([0-9]+(?:\.[0-9]+)?)[ \t\r\n]*$/

export function coerceSample(value: unknown): number | null {
  const number =
    typeof value === "bigint"
      ? Number(value)
      : typeof value === "string"
        ? parseText(value)
        : value
  return typeof number === "number" && Number.isFinite(number) && number >= 0
    ? number
    : null
}

function parseText(text: string): number | null {
  const match = TEXT.exec(text)
  return match ? Number(match[1]) : null
}

export function formatSampleValue(value: unknown): string {
  try {
    const text = value === null ? "null" : typeof value
    const whole = hideCredentials(String(value))
    const bytes = Buffer.from(whole)
    const preview =
      bytes.length > 64 ? bytes.subarray(0, 64).toString() + "…" : whole
    return `${text}(${quote(preview)})`
  } catch {
    return typeof value
  }
}
