import { useState } from 'react'
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '../ui/Button'
import { Input } from '../ui/Input'
import { NativeSelect } from '../ui/NativeSelect'
import { Textarea } from '../ui/Textarea'
import type { AssetEntityType, AssetRef } from '../../../electron/repositories/asset-repository'
import type { BlueprintScene } from '../../../electron/repositories/blueprint-repository'
import { BEAT_KINDS, type SceneBeat } from '../../shared/scene-beat'

const EXPECT_OPTIONS: readonly AssetRef['expect'][] = [
  'appear', 'enter', 'acquire', 'lose', 'use', 'consume', 'conflict', 'resolve', 'mention',
]

export interface SceneMaterialOption { type: AssetEntityType; id: string; name: string; source: string }

export default function SceneBeatsEditor({ scene, options, update, disabled }: {
  scene: BlueprintScene; options: SceneMaterialOption[]; update: (patch: Partial<BlueprintScene>) => void; disabled: boolean
}) {
  const { t } = useTranslation('panels')
  const [choice, setChoice] = useState('')
  const beats = scene.beats ?? []
  const links = scene.assetRefs ?? []
  const selected = options.find(o => o.type + ':' + o.id === choice)
  function setBeat(index: number, patch: Partial<SceneBeat>) {
    update({ beats: beats.map((beat, i) => i === index ? { ...beat, ...patch } : beat) })
  }
  function move(index: number, to: number) {
    if (to < 0 || to >= beats.length) return
    const reordered = [...beats]
    reordered.splice(to, 0, ...reordered.splice(index, 1))
    update({ beats: reordered })
  }
  function addRef() {
    if (!selected || links.some(r => r.type === selected.type && r.id === selected.id)) return
    const ref: AssetRef = { type: selected.type, id: selected.id, expect: 'mention' }
    update({ assetRefs: [...links, ref] })
    setChoice('')
  }
  return <fieldset disabled={disabled} className="space-y-2 pt-2 border-t border-[var(--color-border)]">
    <legend className="text-xs font-medium px-1">{t('sceneBeats.title')}</legend>
    {beats.map((beat, index) => <div key={beat.id} className="space-y-1 border-l-2 border-[var(--color-border)] pl-2">
      <div className="flex flex-wrap items-center gap-1">
        <span className="text-xs tabular-nums">{index + 1}.</span>
        <NativeSelect aria-label={t('sceneBeats.kind')} value={beat.kind} onChange={e => setBeat(index, { kind: e.target.value as SceneBeat['kind'] })} className="w-auto text-xs">
          {BEAT_KINDS.map(kind => <option key={kind} value={kind}>{t('sceneBeats.kinds.' + kind)}</option>)}
        </NativeSelect>
        <Input type="number" min={1} step={1} aria-label={t('sceneBeats.words')} placeholder={t('sceneBeats.words')} value={beat.words ?? ''} className="h-7 w-20 text-xs"
          onChange={e => setBeat(index, { words: Math.max(0, Math.round(Number(e.target.value))) || undefined })} />
        <Button variant="ghost" size="icon" title={t('sceneBeats.up')} aria-label={t('sceneBeats.up')} disabled={!index} onClick={() => move(index, index - 1)}><ArrowUp size={12} /></Button>
        <Button variant="ghost" size="icon" title={t('sceneBeats.down')} aria-label={t('sceneBeats.down')} disabled={index === beats.length - 1} onClick={() => move(index, index + 1)}><ArrowDown size={12} /></Button>
        <Button variant="ghost" size="icon" title={t('sceneBeats.remove')} aria-label={t('sceneBeats.remove')} onClick={() => update({ beats: beats.filter((_, i) => i !== index) })}><Trash2 size={12} /></Button>
      </div>
      <Input className="h-7 text-xs" value={beat.viewpoint} aria-label={t('sceneBeats.viewpoint')} placeholder={t('sceneBeats.viewpoint')} onChange={e => setBeat(index, { viewpoint: e.target.value })} />
      <Textarea rows={2} className="text-xs" value={beat.visibleAction} aria-label={t('sceneBeats.action')} placeholder={t('sceneBeats.action')} onChange={e => setBeat(index, { visibleAction: e.target.value })} />
    </div>)}
    <Button variant="ghost" size="sm" onClick={() => update({ beats: [...beats, { id: crypto.randomUUID(), kind: 'action', viewpoint: '', visibleAction: '' }] })}><Plus size={12} />{t('sceneBeats.add')}</Button>
    <h4 className="text-xs font-medium">{t('sceneBeats.materials')}</h4>
    <div className="flex items-center gap-1">
      <NativeSelect value={choice} aria-label={t('sceneBeats.select')} className="text-xs flex-1" onChange={e => setChoice(e.target.value)}>
        <option value="">{t('sceneBeats.select')}</option>
        {options.map(o => <option key={o.type + ':' + o.id} value={o.type + ':' + o.id} disabled={links.some(r => r.type === o.type && r.id === o.id)}>
          {o.name} · {t('assets.types.' + o.type)}
        </option>)}
      </NativeSelect>
      <Button variant="outline" size="sm" disabled={!selected} onClick={addRef}>{t('sceneBeats.link')}</Button>
    </div>
    {links.map((ref, index) => {
      const option = options.find(o => o.id === ref.id && o.type === ref.type)
      return <div className="text-xs space-y-1" key={ref.type + ref.id + index}>
        <div className="flex items-center gap-1"><strong className="mr-auto">{option?.name ?? ref.id}</strong>
          <NativeSelect aria-label={t('sceneBeats.expectedAction')} value={ref.expect} className="h-6 w-auto text-xs" onChange={e => update({
            assetRefs: links.map((r, i) => i === index ? { ...r, expect: e.target.value as AssetRef['expect'] } : r),
          })}>
            {EXPECT_OPTIONS.map(expect => <option key={expect} value={expect}>{t('sceneBeats.expects.' + expect)}</option>)}
          </NativeSelect>
          <Button variant="ghost" size="icon" aria-label={t('sceneBeats.unlink')} title={t('sceneBeats.unlink')} onClick={() => update({ assetRefs: links.filter((_, i) => i !== index) })}><Trash2 size={12} /></Button>
        </div>
        {option?.source && <details><summary className="cursor-pointer text-[var(--color-text-muted)]">{t('sceneBeats.source')}</summary><p className="whitespace-pre-wrap">{option.source}</p></details>}
        <Textarea rows={2} aria-label={t('sceneBeats.visible')} placeholder={t('sceneBeats.visible')} value={ref.excerpt ?? ''} onChange={e => update({
          assetRefs: links.map((r, i) => i === index ? { ...r, excerpt: e.target.value } : r),
        })} />
      </div>
    })}
  </fieldset>
}
