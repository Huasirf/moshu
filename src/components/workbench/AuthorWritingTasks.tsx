import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AuthorWritingReceipt } from '../../shared/author-core'
import { ipc } from '../../services/ipc-client'

const captions = {
  zh: {
    title: '写作任务', help: '查看本书每次构思、执笔和改稿实际调用的模型。',
    noBook: '打开一本书后，可以查看本书的写作记录。', empty: '本书还没有分工写作的调用记录。',
    loading: '正在读取写作记录…', error: '暂时无法读取写作记录。', retry: '刷新',
    chapter: '第 {n} 章', sources: '写作参考', memories: '记忆条目', tokens: 'Token',
    materials: '阅历构思', prose: '执笔', continuation: '续写', compression: '压缩', revision: '改稿',
    running: '进行中', returned: '模型已返回', failed: '失败', cancelled: '已取消', interrupted: '上次运行已中断',
  },
  en: {
    title: 'Writing tasks', help: 'See which model actually ran each planning, drafting, and revision step for this book.',
    noBook: 'Open a book to read its writing history.', empty: 'No role-based calls have been recorded for this book.',
    loading: 'Loading writing history…', error: 'Writing history is temporarily unavailable.', retry: 'Refresh',
    chapter: 'Chapter {n}', sources: 'References', memories: 'Memory entries', tokens: 'Tokens',
    materials: 'Plan with reading notes', prose: 'Draft', continuation: 'Continue', compression: 'Condense', revision: 'Revise',
    running: 'Running', returned: 'Model returned', failed: 'Failed', cancelled: 'Cancelled', interrupted: 'Interrupted',
  },
}

export default function AuthorWritingTasks({ projectPath }: { projectPath?: string }) {
  const { i18n } = useTranslation()
  const locale = i18n.resolvedLanguage ?? i18n.language ?? 'zh-CN'
  const labels = locale.startsWith('zh') ? captions.zh : captions.en
  const [receipts, setReceipts] = useState<AuthorWritingReceipt[]>()
  const [failed, setFailed] = useState(false)
  const [refresh, setRefresh] = useState(0)

  useEffect(() => {
    if (!projectPath) return
    let live = true
    let timer: ReturnType<typeof setTimeout>
    async function load(path: string) {
      try {
        const result = await ipc.invoke('author-core:writing-receipts', path)
        if (live) { setReceipts(result); setFailed(false) }
      } catch {
        if (live) setFailed(true)
      } finally {
        if (live) timer = setTimeout(() => { void load(path) }, 4000)
      }
    }
    void load(projectPath)
    return () => { live = false; clearTimeout(timer) }
  }, [projectPath, refresh])

  const groups = new Map<string, AuthorWritingReceipt[]>()
  for (const item of receipts ?? []) {
    const group = groups.get(item.executionId)
    if (group) group.push(item)
    else groups.set(item.executionId, [item])
  }
  const time = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'medium' })
  return <section className="author-studio-page" aria-label={labels.title}>
    <header className="author-page-heading">
      <div className="author-page-title"><h2>{labels.title}</h2><p>{labels.help}</p></div>
      {projectPath && <button type="button" className="author-small-button" onClick={() => setRefresh(value => value + 1)}>{labels.retry}</button>}
    </header>
    <div className="author-page-content author-writing-tasks">
      {!projectPath ? <p>{labels.noBook}</p> : failed ? <p role="status">{labels.error}</p>
        : !receipts ? <p role="status">{labels.loading}</p> : receipts.length === 0 ? <p>{labels.empty}</p> : null}
      {[...groups].map(([id, group]) => <section key={id} className="author-writing-task">
        <h3>{time.format(group.at(-1)!.startedAt)} · {id.slice(0, 8)}</h3>
        {[...group].reverse().map(item => <details key={item.id}>
          <summary>{item.chapterNumber ? `${labels.chapter.replace('{n}', String(item.chapterNumber))} · ` : ''}
            {labels[item.stage]} · {item.model} · {labels[item.status]}</summary>
          <p>{time.format(item.startedAt)}{item.finishedAt ? ` → ${time.format(item.finishedAt)}` : ''} · {item.provider}</p>
          {item.stage !== 'materials' && <p>{labels.sources} {item.referenceCount} · {labels.memories} {item.memoryCount}
            {item.tokens !== undefined ? ` · ${labels.tokens} ${item.tokens}` : ''}</p>}
          {item.error && <p className="author-error">{item.error}</p>}
        </details>)}
      </section>)}
    </div>
  </section>
}
