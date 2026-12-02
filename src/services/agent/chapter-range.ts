const chapterNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0

export function requestedRange(start: unknown, end: unknown) {
  if (start === undefined && end === undefined) return null
  const last = end === undefined ? start : end
  if (!chapterNumber(start) || !chapterNumber(last) || last < start) {
    throw new Error('请使用正整数字指定起止章，结束章不能早于起始章')
  }
  return { start, end: last }
}

export function missingChapterRanges(range: { start: number; end: number }, chapterNumbers: number[]) {
  const missing: Array<[number, number]> = []
  let next = range.start
  for (const number of chapterNumbers) {
    if (number > next) missing.push([next, number - 1])
    next = number + 1
  }
  if (next <= range.end) missing.push([next, range.end])
  return missing
}
