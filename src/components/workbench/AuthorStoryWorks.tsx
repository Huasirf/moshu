import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ipc } from '../../services/ipc-client'
import type { ExperienceNote, ReadingBook } from '../../shared/author-experience'
import type { AuthorReferenceEntry } from '../../shared/author-studio'
import { Button } from '../ui/Button'
import AuthorReadingCraft from './AuthorReadingCraft'
import './author-reading.css'

const copy = {
  heading: ['收藏剧情与试写', 'Favorite scenes and practice', 'Избранные сцены и пробы'],
  loading: ['正在读取收藏…', 'Loading favorites…', 'Загрузка избранного…'],
  failed: ['部分收藏暂时无法读取。', 'Some favorites could not be loaded.', 'Часть избранного не удалось загрузить.'],
  retry: ['刷新收藏', 'Refresh favorites', 'Обновить избранное'],
  empty: ['书架和网上学习里收藏的剧情会出现在这里。', 'Scenes saved while reading or studying online will appear here.', 'Здесь появятся сцены, сохранённые при чтении и обучении в сети.'],
  source: ['查看原阅读记录', 'Open reading record', 'Открыть запись чтения'],
  reference: ['查看原学习笔记', 'Open study note', 'Открыть заметку'],
  more: ['显示更多收藏', 'Show more favorites', 'Показать ещё'],
} as const

type Favorite =
  | { kind: 'book'; book: ReadingBook; note: ExperienceNote }
  | { kind: 'reference'; entry: AuthorReferenceEntry }

function favoriteId(item: Favorite) { return item.kind === 'book' ? item.note.id : item.entry.id }

export default function AuthorStoryWorks({ openReading, openReference }: {
  openReading: (sourceId: string, noteId: string) => void
  openReference: (id: string) => void
}) {
  const { i18n } = useTranslation('sidebar')
  const locale = i18n.resolvedLanguage || i18n.language || 'zh-CN'
  const language = locale.startsWith('zh') ? 0 : locale.startsWith('ru') ? 2 : 1
  const label = (key: keyof typeof copy) => copy[key][language]
  const [items, setItems] = useState<Favorite[]>()
  const [limit, setLimit] = useState(8)
  const [failed, setFailed] = useState(false)
  const [refresh, setRefresh] = useState(0)

  useEffect(() => {
    let alive = true
    async function load() {
      const [books, references] = await Promise.allSettled([
        ipc.invoke('author-core:reading-list'),
        ipc.invoke('author-core:reference-list', { kind: 'fiction', query: '喜欢的剧情' }),
      ])
      if (!alive) return
      const notes = books.status === 'fulfilled'
        ? await Promise.allSettled(books.value.map(async book => ({ book, notes: await ipc.invoke('author-core:reading-notes', book.id) })))
        : []
      if (!alive) return
      const bookFavorites: Favorite[] = notes.flatMap(result => result.status === 'fulfilled'
        ? result.value.notes.filter(note => note.craft).map(note => ({ kind: 'book', book: result.value.book, note }))
        : [])
      const webFavorites: Favorite[] = references.status === 'fulfilled'
        ? references.value.filter(entry => /^喜欢的剧情\s*·/u.test(entry.title)).map(entry => ({ kind: 'reference', entry }))
        : []
      setItems([...bookFavorites, ...webFavorites])
      setFailed(books.status === 'rejected' || references.status === 'rejected' || notes.some(result => result.status === 'rejected'))
    }
    void load()
    return () => { alive = false }
  }, [refresh])

  return <section className="author-story-works" aria-label={label('heading')}>
    <header className="author-reading-toolbar">
      <h2>{label('heading')}</h2>
      <Button type="button" size="sm" variant="ghost" onClick={() => setRefresh(value => value + 1)}>{label('retry')}</Button>
    </header>
    {!items && <p className="author-control-muted" role="status">{label('loading')}</p>}
    {failed && <p className="author-error" role="alert">{label('failed')}</p>}
    {items?.length === 0 && !failed && <p className="author-control-muted">{label('empty')}</p>}
    {items?.slice(0, limit).map(item => <article className="author-control-card author-story-work" key={favoriteId(item)}>
      {item.kind === 'book' ? <>
        <p className="author-control-muted">{item.book.title} · {item.note.chapterTitle}</p>
        <AuthorReadingCraft note={item.note} />
        <Button type="button" size="sm" variant="outline" onClick={() => openReading(item.book.id, item.note.id)}>{label('source')}</Button>
      </> : <>
        <h3>{item.entry.title}</h3>
        <p className="author-control-prose">{item.entry.abstract}</p>
        <p className="author-control-muted">{item.entry.locator}</p>
        <Button type="button" size="sm" variant="outline" onClick={() => openReference(item.entry.id)}>{label('reference')}</Button>
      </>}
    </article>)}
    {items && items.length > limit && <Button type="button" size="sm" variant="outline"
      onClick={() => setLimit(value => value + 8)}>{label('more')}</Button>}
  </section>
}
