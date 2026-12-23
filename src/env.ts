export function get(name: string): string | null {
  return clean(process.env[name])
}

export function clean(value: unknown): string | null {
  if (
    typeof value !== "string" &&
    typeof value !== "number" &&
    typeof value !== "boolean"
  ) {
    return null
  }
  const stripped = String(value).trim()
  return stripped.length > 0 ? stripped : null
}

export function turnedOff(value: unknown): boolean {
  const word = clean(value)?.toLowerCase()
  return word != null && ["0", "false", "no"].includes(word)
}
