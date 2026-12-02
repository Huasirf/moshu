export type SelectionRevisionOperation = 'replace' | 'before' | 'after'

export interface DraftSelectionRange {
  from: number
  to: number
  text: string
}

export interface SelectionRevisionRequest {
  projectPath: string
  draftId: number
  draftVersion: string
  coreVersion: string
  blueprintVersion: string | null
  range: DraftSelectionRange
  operation: SelectionRevisionOperation
  replacement: string
  instruction: string
  writer?: { mode: 'standard' | 'persona'; snapshotId?: string; model?: string; executionId?: string }
}

export function draftDisplayText(text: string) {
  return text.replace(/\r\n?/g, '\n')
}

function splitsSurrogate(text: string, offset: number) {
  return /[\uD800-\uDBFF]/u.test(text[offset - 1] ?? '') && /[\uDC00-\uDFFF]/u.test(text[offset] ?? '')
}

export function validDraftRange(content: string, range: DraftSelectionRange) {
  return range && Number.isSafeInteger(range.from) && Number.isSafeInteger(range.to) &&
    range.from >= 0 && range.to > range.from && range.to <= content.length &&
    !splitsSurrogate(content, range.from) && !splitsSurrogate(content, range.to) &&
    content.slice(range.from, range.to) === range.text && Boolean(range.text.trim())
}

/** The reader and CodeMirror display LF. Convert their exact UTF-16 positions to the saved draft. */
export function savedDraftRange(content: string, displayRange: DraftSelectionRange): DraftSelectionRange | null {
  if (!validDraftRange(draftDisplayText(content), displayRange)) return null
  let { from, to } = displayRange
  for (const match of content.matchAll(/\r\n/g)) {
    if (match.index >= to) break
    if (match.index < from) from++
    to++
  }
  return { from, to, text: content.slice(from, to) }
}
