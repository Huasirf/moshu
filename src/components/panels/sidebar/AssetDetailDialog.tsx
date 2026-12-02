/**
 * AssetDetailDialog — 资产详情抽屉
 *
 * 资产库与现状面板共用；展示资产基础信息与 type_data 扩展字段。
 * 事件资产复用 description 保存全貌，并在 type_data 中保存结构化事件档案。
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from '../../ui/Dialog'
import type { AssetData } from '../../../../electron/repositories/asset-repository'
import { EVENT_ASSET_FIELDS, type EventAssetFieldKey } from '../../../shared/asset-event'
import { ipc } from '../../../services/ipc-client'
import { requestEditorReveal } from '../../../services/editor-reveal'
import type { ChapterSearchResult } from '../../../../electron/repositories/chapter-search-repository'
import { openBuiltinEditor, openDraftTab, resolveDraftTab } from './SidebarShared'
import { useEditorStore } from '../../../stores/editor-store'
import { useProjectStore } from '../../../stores/project-store'
import { useAssetStore } from '../../../stores/asset-store'
import { Button } from '../../ui/Button'
import { Input } from '../../ui/Input'
import { Label } from '../../ui/Label'
import { NativeSelect } from '../../ui/NativeSelect'
import { Textarea } from '../../ui/Textarea'
import { toast } from '../../ui/Toast'

interface Props {
  asset: AssetData | null
  open: boolean
  onOpenChange: (open: boolean) => void
}

interface AssetFormState {
  name: string
  summary: string
  description: string
  status: AssetData['status']
  firstChapter: string
  lastChapter: string
  tags: string
  typeData: Record<string, unknown>
}

const TYPE_LABEL_KEYS: Record<string, string> = {
  character: 'assets.types.character',
  item: 'assets.types.item',
  location: 'assets.types.location',
  skill: 'assets.types.skill',
  faction: 'assets.types.faction',
  secret: 'assets.types.secret',
  event: 'assets.types.event',
  number: 'assets.types.number',
}

const STATUSES: AssetData['status'][] = ['active', 'inactive', 'archived']
const EVENT_FIELD_KEYS = new Set<string>(EVENT_ASSET_FIELDS.map(field => field.key))

function formFromAsset(asset: AssetData): AssetFormState {
  return {
    name: asset.name,
    summary: asset.summary,
    description: asset.description,
    status: asset.status,
    firstChapter: asset.firstChapter ? String(asset.firstChapter) : '',
    lastChapter: asset.lastChapter ? String(asset.lastChapter) : '',
    tags: asset.tags.join('，'),
    typeData: { ...(asset.typeData ?? {}) },
  }
}

export function AssetDetailDialog({ asset, open, onOpenChange }: Props) {
  const { t } = useTranslation('panels')
  const projectPath = useProjectStore(s => s.currentProject?.path ?? '')
  const [localAsset, setLocalAsset] = useState<AssetData | null>(null)
  const currentAsset = asset && localAsset?.id === asset.id ? localAsset : asset
  // P4-4：大纲中出现该资产的章节（来自 blueprints.asset_refs）
  const assetKey = currentAsset ? `${currentAsset.entityType}:${currentAsset.id}` : ''
  const [appearanceData, setAppearanceData] = useState<{
    key: string
    items: Array<{ chapterNumber: number; title: string }>
  }>({ key: '', items: [] })
  // P5-3：正文中出现该资产的章节（全文搜索，含命中位置用于跳转）
  const [textAppearanceData, setTextAppearanceData] = useState<{
    key: string
    items: Array<{
      chapterNumber: number
      title: string
      draftId: number
      status: string
      matchCount: number
      offset: number
      length: number
      match: string
    }>
  }>({ key: '', items: [] })
  const [form, setForm] = useState<AssetFormState | null>(null)
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const assetRef = useRef(asset)
  assetRef.current = asset

  useEffect(() => {
    const nextAsset = assetRef.current
    setLocalAsset(null)
    setEditing(false)
    setForm(nextAsset ? formFromAsset(nextAsset) : null)
  }, [asset?.id])

  useEffect(() => {
    if (!open || !assetKey) return
    let cancelled = false
    const type = assetKey.split(':')[0]
    const id = assetKey.slice(type.length + 1)

    ipc.invoke('db:blueprint-get-all').then((list) => {
      if (cancelled || !Array.isArray(list)) return
      const matched = list
        .filter((bp) => (bp.assetRefs ?? []).some((ref) =>
          ref.type === type && String(ref.id) === id))
        .map((bp) => ({ chapterNumber: bp.chapterNumber, title: bp.title || '' }))
        .sort((a, b) => a.chapterNumber - b.chapterNumber)
      setAppearanceData({ key: assetKey, items: matched })
    }).catch(() => {
      if (!cancelled) setAppearanceData({ key: assetKey, items: [] })
    })

    const assetName = currentAsset?.name?.trim() ?? ''
    if (assetName) {
      ipc.invoke('db:search-chapters', assetName).then((result) => {
        if (cancelled) return
        const chapters = (result as ChapterSearchResult | null)?.chapters ?? []
        const items = chapters
          .filter((ch) => ch.matchCount > 0 && ch.hits.length > 0)
          .map((ch) => {
            const hit = ch.hits[0]
            return {
              chapterNumber: ch.chapterNumber,
              title: ch.title,
              draftId: ch.draftId,
              status: ch.status,
              matchCount: ch.matchCount,
              offset: hit.offset,
              length: hit.length,
              match: hit.match,
            }
          })
          .sort((a, b) => a.chapterNumber - b.chapterNumber)
        setTextAppearanceData({ key: assetKey, items })
      }).catch(() => {
        if (!cancelled) setTextAppearanceData({ key: assetKey, items: [] })
      })
    }

    return () => { cancelled = true }
  }, [open, assetKey, currentAsset?.name])

  if (!currentAsset) return null
  const appearances = appearanceData.key === assetKey ? appearanceData.items : []
  const textAppearances = textAppearanceData.key === assetKey ? textAppearanceData.items : []

  const isEvent = currentAsset.entityType === 'event'
  const typeLabel = TYPE_LABEL_KEYS[currentAsset.entityType] ? t(TYPE_LABEL_KEYS[currentAsset.entityType]) : currentAsset.entityType
  const statusLabel = t(`assets.status.${currentAsset.status}`)
  const typeEntries = Object.entries(currentAsset.typeData ?? {})
    .filter(([key]) => !isEvent || !EVENT_FIELD_KEYS.has(key))

  const row = (label: string, value: ReactNode) => (
    <div className="flex gap-3 text-xs leading-5">
      <span className="w-24 shrink-0" style={{ color: 'var(--color-text-muted)' }}>{label}</span>
      <span className="flex-1 break-words whitespace-pre-wrap" style={{ color: 'var(--color-text)' }}>{value}</span>
    </div>
  )

  const setField = (key: keyof Omit<AssetFormState, 'typeData'>, value: string | AssetData['status']) => {
    setForm(prev => prev ? { ...prev, [key]: value } : prev)
  }
  const setEventField = (key: EventAssetFieldKey, value: string) => {
    setForm(prev => prev ? { ...prev, typeData: { ...prev.typeData, [key]: value } } : prev)
  }

  const save = async () => {
    if (!form || !currentAsset) return
    const name = form.name.trim()
    if (!name || saving) return
    setSaving(true)
    try {
      const result = await ipc.invoke('db:asset-upsert', {
        id: currentAsset.id,
        entityType: currentAsset.entityType,
        name,
        summary: form.summary,
        description: form.description,
        status: form.status,
        firstChapter: Number(form.firstChapter) || 0,
        lastChapter: Number(form.lastChapter) || 0,
        tags: form.tags.split(/[,，]/).map(tag => tag.trim()).filter(Boolean),
        typeData: form.typeData,
      })
      if (!result.success) throw new Error(result.error || 'SAVE_FAILED')
      const updated = result.id ? await ipc.invoke('db:asset-get', result.id) : null
      if (updated) setLocalAsset(updated)
      if (projectPath) await useAssetStore.getState().load(projectPath, true)
      setEditing(false)
      toast.success(t('assets.saveSuccess'))
    } catch (error) {
      toast.error(t('assets.saveFailed', { error: String(error) }))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader className="flex items-start justify-between gap-3 pr-10">
          <div className="min-w-0">
            <DialogTitle className="truncate">{currentAsset.name}</DialogTitle>
            <DialogDescription>{typeLabel} · {statusLabel}</DialogDescription>
          </div>
          {!editing && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setForm(formFromAsset(currentAsset))
                setEditing(true)
              }}
            >
              {t('assets.edit')}
            </Button>
          )}
        </DialogHeader>

        <div className="max-h-[68vh] overflow-y-auto px-6 py-4 space-y-3">
          {editing && form ? (
            <div className="space-y-3">
              <div>
                <Label htmlFor="asset-name">{t('assets.name')}</Label>
                <Input
                  id="asset-name"
                  value={form.name}
                  maxLength={200}
                  onChange={e => setField('name', e.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="asset-summary">{t('assets.summary')}</Label>
                <Textarea
                  id="asset-summary"
                  rows={2}
                  value={form.summary}
                  onChange={e => setField('summary', e.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="asset-description">{t(isEvent ? 'assets.eventOverview' : 'assets.description')}</Label>
                <Textarea
                  id="asset-description"
                  rows={4}
                  value={form.description}
                  onChange={e => setField('description', e.target.value)}
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label htmlFor="asset-status">{t('assets.statusLabel')}</Label>
                  <NativeSelect
                    id="asset-status"
                    value={form.status}
                    onChange={e => setField('status', e.target.value as AssetData['status'])}
                  >
                    {STATUSES.map(status => (
                      <option key={status} value={status}>{t(`assets.status.${status}`)}</option>
                    ))}
                  </NativeSelect>
                </div>
                <div>
                  <Label htmlFor="asset-tags">{t('assets.tags')}</Label>
                  <Input
                    id="asset-tags"
                    value={form.tags}
                    placeholder={t('assets.tagsHint')}
                    onChange={e => setField('tags', e.target.value)}
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label htmlFor="asset-first-chapter">{t('assets.firstChapter')}</Label>
                  <Input
                    id="asset-first-chapter"
                    type="number"
                    min={0}
                    value={form.firstChapter}
                    onChange={e => setField('firstChapter', e.target.value)}
                  />
                </div>
                <div>
                  <Label htmlFor="asset-last-chapter">{t('assets.lastChapter')}</Label>
                  <Input
                    id="asset-last-chapter"
                    type="number"
                    min={0}
                    value={form.lastChapter}
                    onChange={e => setField('lastChapter', e.target.value)}
                  />
                </div>
              </div>

              {isEvent && (
                <fieldset className="space-y-2 rounded-lg p-3" style={{ border: '1px solid var(--color-border)' }}>
                  <legend className="px-1 text-xs font-medium" style={{ color: 'var(--color-text-secondary)' }}>
                    {t('assets.eventFieldsTitle')}
                  </legend>
                  {EVENT_ASSET_FIELDS.map(field => (
                    <div key={field.key}>
                      <Label htmlFor={`asset-event-${field.key}`}>{t(field.labelKey)}</Label>
                      <Textarea
                        id={`asset-event-${field.key}`}
                        rows={2}
                        value={typeof form.typeData[field.key] === 'string' ? form.typeData[field.key] as string : ''}
                        onChange={e => setEventField(field.key, e.target.value)}
                      />
                    </div>
                  ))}
                  <p className="text-[10px]" style={{ color: 'var(--color-text-muted)' }}>
                    {t('assets.eventFieldsHint')}
                  </p>
                </fieldset>
              )}
            </div>
          ) : (
            <>
              <div className="space-y-2">
                {row(t('assets.summary'), currentAsset.summary || '—')}
                {row(t(isEvent ? 'assets.eventOverview' : 'assets.description'), currentAsset.description || '—')}
                {row(t('assets.chapterRange'), `${currentAsset.firstChapter || '—'} ~ ${currentAsset.lastChapter || '—'}`)}
                {row(t('assets.tags'), currentAsset.tags.length ? currentAsset.tags.join(' / ') : '—')}
              </div>

              {isEvent && (
                <div className="pt-3 mt-1 space-y-2" style={{ borderTop: '1px solid var(--color-border)' }}>
                  <div className="text-xs font-medium" style={{ color: 'var(--color-text-secondary)' }}>
                    {t('assets.eventFieldsTitle')}
                  </div>
                  {EVENT_ASSET_FIELDS.map(field => {
                    const value = currentAsset.typeData?.[field.key]
                    return row(t(field.labelKey), typeof value === 'string' && value.trim() ? value : '—')
                  })}
                  <div className="text-[10px]" style={{ color: 'var(--color-text-muted)' }}>
                    {t('assets.eventFieldsHint')}
                  </div>
                </div>
              )}

              {typeEntries.length > 0 && (
                <div className="pt-3 mt-1 space-y-2" style={{ borderTop: '1px solid var(--color-border)' }}>
                  <div className="text-xs font-medium" style={{ color: 'var(--color-text-secondary)' }}>
                    {t('assets.typeData')}
                  </div>
                  {typeEntries.map(([key, value]) => (
                    row(key, typeof value === 'object' ? JSON.stringify(value) : String(value))
                  ))}
                </div>
              )}

              <div className="pt-3 mt-1 space-y-2" style={{ borderTop: '1px solid var(--color-border)' }}>
                <div className="text-xs font-medium" style={{ color: 'var(--color-text-secondary)' }}>
                  {t('assets.appearances')}
                </div>
                {appearances.length === 0 ? (
                  <div className="text-xs" style={{ color: 'var(--color-text-muted)' }}>
                    {t('assets.appearancesEmpty')}
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-1">
                    {appearances.map((item) => (
                      <button
                        key={item.chapterNumber}
                        className="text-[11px] px-2 py-0.5 rounded"
                        style={{ background: 'var(--color-hover)', color: 'var(--color-text)' }}
                        onClick={() => {
                          onOpenChange(false)
                          useEditorStore.getState().focusChapter(item.chapterNumber)
                          openBuiltinEditor('chapter-card-editor', t('outlineTree.openBlueprint'), 'chapter-card')
                        }}
                      >
                        {item.chapterNumber}. {item.title || t('outlineTree.noTitle')}
                      </button>
                    ))}
                  </div>
                )}
                <div className="text-[10px]" style={{ color: 'var(--color-text-muted)' }}>
                  {t('assets.appearancesHint')}
                </div>
              </div>

              <div className="pt-3 mt-1 space-y-2" style={{ borderTop: '1px solid var(--color-border)' }}>
                <div className="text-xs font-medium" style={{ color: 'var(--color-text-secondary)' }}>
                  {t('assets.textAppearances')}
                </div>
                {textAppearances.length === 0 ? (
                  <div className="text-xs" style={{ color: 'var(--color-text-muted)' }}>
                    {t('assets.textAppearancesEmpty')}
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-1">
                    {textAppearances.map((item) => (
                      <button
                        key={item.chapterNumber}
                        className="text-[11px] px-2 py-0.5 rounded"
                        style={{ background: 'var(--color-hover)', color: 'var(--color-text)' }}
                        title={t('assets.textAppearancesHint')}
                        onClick={() => {
                          onOpenChange(false)
                          const target = resolveDraftTab(item.draftId, item.status === 'finalized')
                          void openDraftTab(target, `${item.chapterNumber}. ${item.title || t('outlineTree.noTitle')}`)
                            .then(() => {
                              requestEditorReveal({
                                filePath: target.filePath,
                                from: item.offset,
                                to: item.offset + item.length,
                                text: item.match,
                              })
                            })
                        }}
                      >
                        {item.chapterNumber}. {item.title || t('outlineTree.noTitle')}
                        {item.matchCount > 1 && (
                          <span style={{ color: 'var(--color-text-muted)' }}> ×{item.matchCount}</span>
                        )}
                      </button>
                    ))}
                  </div>
                )}
                <div className="text-[10px]" style={{ color: 'var(--color-text-muted)' }}>
                  {t('assets.textAppearancesHint')}
                </div>
              </div>
            </>
          )}
        </div>

        {editing && (
          <DialogFooter>
            <span />
            <div className="flex items-center gap-2">
              <Button variant="ghost" disabled={saving} onClick={() => { setForm(formFromAsset(currentAsset)); setEditing(false) }}>
                {t('assets.cancel')}
              </Button>
              <Button variant="ai" disabled={saving || !form?.name.trim()} onClick={() => void save()}>
                {saving ? t('assets.saving') : t('assets.save')}
              </Button>
            </div>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  )
}
