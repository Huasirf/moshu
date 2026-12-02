const safetyNote = /<ds_safety>\s*\[用户未成年\]\s*(?:是|否)\s*\[分类\][^\r\n]{1,40}\s*\[判定\][\s\S]{1,600}?\s*\[规则\][^\r\n]{1,160}\s*<\/ds_safety>\s*Safe\s*$/u

/** Removes the known provider safety annotation only when it is a complete final suffix. */
export function stripAuthorSafetyAnnotation(value: string): string {
  const match = safetyNote.exec(value)
  if (!match) return value

  const prefix = value.slice(0, match.index)
  const openFences = prefix.match(/^[ \t]*```[^\r\n]*$/gmu)?.length ?? 0
  if (openFences % 2 !== 0) return value

  return prefix.trimEnd()
}

export function sanitizeAuthorAssistantEvents<T extends { type: string; data: string }>(events: T[]): T[] {
  return events.map(event => event.type === 'assistant'
    ? { ...event, data: stripAuthorSafetyAnnotation(event.data) }
    : event)
}
