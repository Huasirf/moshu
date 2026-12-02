import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { ipc } from '../../services/ipc-client'
import type { AuthorGrowthProfile } from '../../shared/author-growth'

const labels = {
  title: ['自动收藏规则', 'Auto-collection rules', 'Правила автосохранения'],
  on: ['已配置', 'Configured', 'Настроено'],
  off: ['已关闭', 'Off', 'Выключено'],
  description: [
    '只自动收藏自主学习中完整读取、具有正文依据的公开网页。部分覆盖、评论、字幕和其他笔记仍会进入待核对的参考候选。是否上网由插件权限和日程控制。',
    'Auto-collection applies to public webpages read in full during independent study, with evidence from the main text. Partial reads, comments, subtitles, and other notes still go to reference candidates. Plugin permissions and schedules control internet access.',
    'Автосохранение доступно для полностью прочитанных публичных веб-страниц с источниками в основном тексте. Неполные материалы, комментарии, субтитры и прочие заметки требуют проверки. Доступ в интернет зависит от разрешений и расписания.',
  ],
  hosts: ['允许的域名', 'Allowed domains', 'Разрешённые домены'],
  help: [
    '每行一个完整域名，最多 15 个。只匹配填写的域名，子域名请另写一行。清空域名可关闭自动收藏。',
    'One exact domain per line, up to 15. List subdomains separately. Clear the list to turn off auto-collection.',
    'Один точный домен на строку, до 15. Укажите поддомены отдельно. Пустой список выключает автосохранение.',
  ],
  quota: ['每日自动收藏上限', 'Daily auto-collection limit', 'Дневной лимит автосохранения'],
  invalid: [
    '请填写最多 15 个有效域名，使用英文字符或 Punycode，例如 example.org。',
    'Enter up to 15 valid ASCII domain names, for example example.org. Use Punycode for internationalized names.',
    'Введите до 15 допустимых доменов ASCII, например example.org. Для международных доменов используйте Punycode.',
  ],
  load: ['正在读取规则…', 'Loading rules…', 'Загрузка правил…'],
  loadError: ['无法读取自动收藏规则。', 'Could not load auto-collection rules.', 'Не удалось загрузить правила автосохранения.'],
  reload: ['重新读取设置', 'Reload settings', 'Загрузить настройки снова'],
  save: ['保存规则', 'Save rules', 'Сохранить правила'],
  saved: ['已保存自动收藏规则。', 'Auto-collection rules saved.', 'Правила автосохранения сохранены.'],
  saveError: ['无法保存规则，已保留本次输入。', 'Could not save the rules. Your edits are still here.', 'Не удалось сохранить правила. Данные остались в форме.'],
  conflict: [
    '设置已在别处更新。本次输入仍可复制，读取最新设置后可以重新修改。',
    'The settings changed elsewhere. You can copy your edits, then reload and review the latest settings.',
    'Настройки изменились. Вы можете скопировать правки, затем загрузить актуальную версию.',
  ],
} as const

interface RuleDraft { revision: number; hosts: string; limit: number }
type Result = 'loadError' | 'saveError' | 'conflict' | 'saved'

const maxHosts = 15
const defaultLimit = 2
const domainPattern = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/u

function toDraft(profile: AuthorGrowthProfile): RuleDraft {
  return { revision: profile.revision, hosts: profile.autoCollectHosts?.join('\n') ?? '', limit: profile.autoCollectDailyLimit ?? defaultLimit }
}

export default function AuthorAutoCollectPanel() {
  const { i18n } = useTranslation()
  const locale = i18n.resolvedLanguage || i18n.language
  const language = locale?.startsWith('zh') ? 0 : locale?.startsWith('ru') ? 2 : 1
  const label = (key: keyof typeof labels) => labels[key][language]
  const [open, setOpen] = useState(false)
  const [readRevision, setReadRevision] = useState(0)
  const [profile, setProfile] = useState<AuthorGrowthProfile>()
  const [draft, setDraft] = useState<RuleDraft>()
  const [result, setResult] = useState<Result>()
  const [saving, setSaving] = useState(false)
  const writing = useRef(false)
  const epoch = useRef(0)

  useEffect(() => {
    if (!open) return
    let live = true
    const issued = epoch.current
    const canApply = () => live && !writing.current && issued === epoch.current
    void ipc.invoke('author-core:growth-state').then(
      record => {
        if (!canApply()) return
        setProfile(record.profile)
        setResult(previous => previous === 'loadError' ? undefined : previous)
      },
      () => { if (canApply()) setResult('loadError') },
    )
    return () => { live = false }
  }, [open, readRevision])

  const fields = draft ?? (profile && toDraft(profile))
  const hosts = [...new Set((fields?.hosts ?? '').split(/\r?\n/u).map(line => line.trim().toLowerCase()).filter(Boolean))]
  const invalid = hosts.length > maxHosts || hosts.some(host => host.length > 180 || !domainPattern.test(host))
  const conflict = result === 'conflict' || Boolean(draft && profile && draft.revision !== profile.revision)

  function reload() {
    epoch.current++
    setResult(undefined)
    setDraft(undefined)
    setProfile(undefined)
    setReadRevision(previous => previous + 1)
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (writing.current || !profile || !draft || invalid || conflict) return
    writing.current = true
    epoch.current++
    setSaving(true)
    setResult(undefined)
    try {
      const updated = await ipc.invoke('author-core:growth-settings', {
        ...profile, revision: draft.revision, autoCollectHosts: hosts, autoCollectDailyLimit: draft.limit,
      })
      setProfile(updated)
      setDraft(undefined)
      setResult('saved')
    } catch (error) {
      setResult(String(error).includes('AUTHOR_GROWTH_REVISION_CONFLICT') ? 'conflict' : 'saveError')
    } finally {
      writing.current = false
      setSaving(false)
    }
  }

  return <details className="author-memory-entry mb-3" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><span>{label('title')}</span>{profile && <small>{label(profile.autoCollectHosts?.length ? 'on' : 'off')}</small>}</summary>
    {open && <>
      <p className="author-memory-text">{label('description')}</p>
      {conflict && <p className="author-error" role="alert">{label('conflict')}</p>}
      {result && result !== 'conflict' && <p className={result === 'saved' ? 'author-memory-meta' : 'author-error'}
        role={result === 'saved' ? 'status' : 'alert'}>{label(result)}</p>}
      {!fields && !result && <p className="author-memory-meta" role="status">{label('load')}</p>}
      {fields && <form className="author-memory-form" onSubmit={event => { void save(event) }}>
        <label>{label('hosts')}
          <textarea rows={3} maxLength={maxHosts * 181} spellCheck={false} disabled={saving} value={fields.hosts}
            placeholder="example.org" aria-invalid={invalid} onChange={event => {
              setDraft({ ...fields, hosts: event.currentTarget.value })
              if (result === 'saved') setResult(undefined)
            }} />
          <small className="author-runtime-muted">{label('help')}</small>
        </label>
        {invalid && <p className="author-error" role="alert">{label('invalid')}</p>}
        <label>{label('quota')}
          <select value={fields.limit} disabled={saving} onChange={event => {
            setDraft({ ...fields, limit: Number(event.currentTarget.value) })
            if (result === 'saved') setResult(undefined)
          }}>
            {[1, 2, 3, 4, 5].map(limit => <option key={limit} value={limit}>{limit}</option>)}
          </select>
        </label>
        <div className="author-memory-actions">
          <button type="submit" className="author-small-button" disabled={!draft || invalid || conflict || saving}>{label('save')}</button>
          {conflict && <button type="button" className="author-small-button" onClick={reload} disabled={saving}>{label('reload')}</button>}
        </div>
      </form>}
      {result === 'loadError' && <button type="button" className="author-small-button" onClick={reload}>{label('reload')}</button>}
    </>}
  </details>
}
