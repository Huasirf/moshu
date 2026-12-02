import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { AuthorEnvoyReadResult } from '../../../electron/services/author-envoy'
import { ipc } from '../../services/ipc-client'

export default function AuthorEnvoyPanel({ version, enabled, reload }: { version?: string; enabled: boolean; reload: () => void }) {
  const { i18n } = useTranslation()
  const zh = i18n.language.startsWith('zh')
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<AuthorEnvoyReadResult | null>(null)

  async function perform(action: 'configure' | 'read' | 'disable') {
    setBusy(true)
    setError('')
    setResult(null)
    try {
      if (action === 'configure') {
        if (await ipc.invoke('author-core:envoy-configure')) reload()
      } else if (action === 'disable') {
        await ipc.invoke('author-core:envoy-disable')
        reload()
      } else setResult(await ipc.invoke('author-core:envoy-read', url.trim()))
    } catch (cause) {
      const code = String(cause).match(/\b(?:envoy_[a-z_]+|unsafe_[a-z_]+|dns_failed|AUTHOR_NETWORK_[A-Z_]+)\b/u)?.[0]
      setError(code ?? (zh ? 'Envoy 操作失败。请检查本机运行时及网络。' : 'Envoy operation failed. Check the runtime and network.'))
    } finally { setBusy(false) }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (version && enabled && !busy && url.trim()) void perform('read')
  }

  return <section className="grid gap-2 rounded-md border border-[var(--color-border)] p-3 text-xs">
    <p>{version ? `Envoy ${version}` : (zh ? '请选择 Envoy 0.1.63 的本机程序，墨枢会启动它并检测读取接口。' : 'Select a local Envoy 0.1.63 executable to check its reader.')}</p>
    <div className="flex flex-wrap gap-2">
      <button type="button" className="author-small-button" disabled={busy} onClick={() => void perform('configure')}>
        {zh ? '选择程序并检测' : 'Select and check executable'}
      </button>
      {version && <button type="button" className="author-small-button" disabled={busy} onClick={() => void perform('disable')}>
        {zh ? '停用 Envoy' : 'Disable Envoy'}
      </button>}
    </div>
    {version && <form className="flex flex-wrap gap-2" onSubmit={submit}>
      <input type="url" aria-label={zh ? 'Envoy 读取链接' : 'Envoy source URL'} placeholder="https://…" maxLength={1000}
        value={url} onChange={event => setUrl(event.currentTarget.value)} disabled={busy || !enabled} />
      <button type="submit" className="author-small-button" disabled={busy || !enabled || !url.trim()}>{zh ? '读取指定公开链接' : 'Read public link'}</button>
    </form>}
    {version && <p>{zh ? '读取公开文本和可取得的字幕。需要同时允许公开网页与 B 站来源。显示范围以回执为准。'
      : 'Reads public text and available captions. Both public web and Bilibili access must be enabled. The receipt shows actual coverage.'}</p>}
    {error && <p role="alert">{error}</p>}
    {result && <div role="status" className="grid gap-1">
      <p>{result.status} · {zh ? `证据 ${result.evidence.length} 项` : `${result.evidence.length} evidence items`} {result.code}</p>
      {result.coverage.map(item => <p key={item.modality}>{item.modality} · {item.extraction} · {item.returned ?? '—'}</p>)}
      {result.unresolved.map((item, index) => <p key={index}>{item}</p>)}
      <ol className="max-h-52 overflow-auto whitespace-pre-wrap">
        {result.evidence.map((item, index) => <li key={index}>
          {item.startSeconds !== null && `${item.startSeconds.toFixed(2)}–${item.endSeconds?.toFixed(2)}s · `}{item.text}
        </li>)}
      </ol>
    </div>}
  </section>
}
