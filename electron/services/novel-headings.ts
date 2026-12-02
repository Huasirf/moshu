/** Chinese, English and Markdown headings in plain-text novels. */
export const CHAPTER_PATTERNS = [
  /^第[一二三四五六七八九十百千零\d]+章[\s：:·—-]*(.*)/,
  /^Chapter\s+(\d+)[\s：:·—-]*(.*)/i,
  /^#{1,3}\s+(?:第[一二三四五六七八九十百千零\d]+章|Chapter\s+\d+)[\s：:·—-]*(.*)/i,
]
