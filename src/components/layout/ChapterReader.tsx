import { useImperativeHandle, useLayoutEffect, useMemo, useRef, type Ref } from 'react'
import { useTranslation } from 'react-i18next'
import type { EditorTab } from '../../stores/editor-store'
import { countDraftWords } from '../../services/text-integrity'
import { resolveRevealRange, subscribeEditorReveal, takeEditorReveal, type EditorRevealRequest } from '../../services/editor-reveal'

export default function ChapterReader({ tab, book, positions, editLocation }: {
  tab: EditorTab; book: string; positions: Map<string, number>; editLocation: Ref<() => EditorRevealRequest | null>
}) {
  const { t } = useTranslation('layout')
  const scroll = useRef<HTMLDivElement>(null)
  const key = JSON.stringify([book, tab.id])
  const content = useMemo(() => (tab.content ?? '').replace(/\r\n?/g, '\n'), [tab.content])
  const paragraphs = useMemo(() => Array.from(content.matchAll(/[^\n]+/g)).filter(match => match[0].trim()), [content])
  const count = useMemo(() => countDraftWords(content), [content])
  const chapter = tab.chapterNumber == null ? '' : t('workbench.chapter', { number: tab.chapterNumber })
  const hasStoryTitle = chapter && tab.name !== chapter
  const readingTitle = hasStoryTitle && tab.name.startsWith(chapter + ' · ') ? tab.name.slice(chapter.length + 3) : tab.name
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = positions.get(key) ?? 0
  }, [key, positions])
  // Paragraphs carry original UTF-16 offsets, including omitted blank lines. Repeated
  // sentences, indentation and emoji therefore map to the same range as CodeMirror.
  useImperativeHandle(editLocation, () => () => {
    const body = scroll.current
    if (!body || !tab.filePath) return null
    const selection = window.getSelection()
    const selected = selection?.rangeCount ? selection.getRangeAt(0) : null
    const offsetOf = (node: Node, offset: number) => {
      const para = (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>('p[data-start]')
      if (!para || !body.contains(para)) return null
      const prefix = document.createRange()
      prefix.selectNodeContents(para)
      prefix.setEnd(node, offset)
      return Number(para.dataset.start) + prefix.toString().length
    }
    if (selected && !selected.collapsed) {
      const from = offsetOf(selected.startContainer, selected.startOffset)
      const to = offsetOf(selected.endContainer, selected.endOffset)
      if (from !== null && to !== null && to > from) return { filePath: tab.filePath, from, to, text: content.slice(from, to), select: true }
    }
    const top = body.getBoundingClientRect().top
    const line = Array.from(body.querySelectorAll<HTMLElement>('p[data-start]')).find(p => p.getBoundingClientRect().bottom > top)
    const from = Number(line?.dataset.start ?? 0)
    return { filePath: tab.filePath, from, to: from, text: '' }
  }, [content, tab.filePath])
  useLayoutEffect(() => {
    if (!tab.filePath) return
    const reveal = (filePath: string) => {
      if (filePath !== tab.filePath || !scroll.current) return
      const req = takeEditorReveal(filePath)
      if (!req) return
      const { from, to, exact } = resolveRevealRange(content, req)
      const lines = [...scroll.current.querySelectorAll<HTMLElement>('p[data-start]')]
      const at = (offset: number) => lines.find(p => Number(p.dataset.start) + (p.textContent?.length ?? 0) >= offset) ?? lines.at(-1)
      const first = at(from), last = at(to)
      if (!first || !last) return
      first.scrollIntoView({ block: 'center' })
      if (exact && first.firstChild && last.firstChild) {
        const range = document.createRange()
        range.setStart(first.firstChild, Math.min(first.firstChild.textContent?.length ?? 0, Math.max(0, from - Number(first.dataset.start))))
        range.setEnd(last.firstChild, Math.min(last.firstChild.textContent?.length ?? 0, Math.max(0, to - Number(last.dataset.start))))
        const selection = window.getSelection()
        selection?.removeAllRanges()
        selection?.addRange(range)
      }
    }
    reveal(tab.filePath)
    return subscribeEditorReveal(reveal)
  }, [tab.filePath, content])
  return (
    <div ref={scroll} className="workbench-reader" tabIndex={0} aria-label={tab.name}
      onScroll={e => { if (e.currentTarget.clientHeight > 0) positions.set(key, e.currentTarget.scrollTop) }}>
      <article>
        <header>
          {hasStoryTitle && <div className="workbench-chapter-number">{chapter}</div>}
          <h1>{readingTitle}</h1>
          <small>{t('workbench.characters', { count })}</small>
        </header>
        {paragraphs.map(match => <p key={match.index} data-start={match.index}>{match[0]}</p>)}
      </article>
    </div>
  )
}
