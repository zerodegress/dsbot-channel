/** Longest web address a line may print; a longer one is left out whole, never cut. */
export const SAFE_URL_MAX = 512

function unsafe(code: number): boolean {
  return code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)
}

/**
 * A url a reader may print: http(s) only, never with credentials, one line,
 * under the ceiling, and never cut into half an address.
 */
export function safeUrl(value: string | null | undefined, max = SAFE_URL_MAX): string | undefined {
  if (value === null || value === undefined) return undefined
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return undefined
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
  url.username = ''
  url.password = ''
  const text = url.toString()
  const points = Array.from(text)
  if (points.length > max) return undefined
  for (const char of points) {
    if (char === ']' || unsafe(char.codePointAt(0) ?? 0)) return undefined
  }
  return text
}
