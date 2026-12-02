import { useState, type ReactNode } from 'react'
import { PenLine } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { BlueprintData, BlueprintScene } from '../../../electron/repositories/blueprint-repository'
import { readSceneBeats } from '../../shared/scene-beat'
import './blueprint-sheet.css'

function cleanText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function positiveInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

function nonNegativeInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function cleanList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of value) {
    const next = cleanText(item)
    if (next && !seen.has(next)) {
      seen.add(next)
      result.push(next)
    }
  }
  return result
}

function isScene(value: unknown): value is BlueprintScene {
  return Boolean(value) && typeof value === 'object'
}

function sceneKey(scene: BlueprintScene, index: number): string {
  const id = cleanText(scene.id)
  return id ? 'id:' + id : 'index:' + index
}

function Section({ title, children }: { title: string; children?: ReactNode }) {
  if (children === undefined || children === null || children === false || children === '') return null
  return <section className="bp-section">
    <h2 className="bp-section__title">{title}</h2>
    <div className="bp-section__body">{children}</div>
  </section>
}

function Fact({ label, children }: { label: string; children?: ReactNode }) {
  if (children === undefined || children === null || children === false || children === '') return null
  return <div className="bp-fact">
    <dt>{label}</dt>
    <dd>{children}</dd>
  </div>
}

function SceneTimeline({ scenes }: { scenes: BlueprintScene[] }) {
  const { t } = useTranslation(['panels', 'editors'])
  const [openScenes, setOpenScenes] = useState<Set<string>>(() => new Set(scenes[0] ? [sceneKey(scenes[0], 0)] : []))
  const listSeparator = t('panels:storyTimeline.characterSeparator')

  return <ol className="bp-scenes">
    {scenes.map((scene, index) => {
      const key = sceneKey(scene, index)
      const title = cleanText(scene.title)
      const summary = cleanText(scene.summary)
      const goal = cleanText(scene.goal)
      const conflict = cleanText(scene.conflict)
      const turn = cleanText(scene.turn)
      const location = cleanText(scene.location)
      const characters = cleanList(scene.characters)
      const props = cleanList(scene.props)
      const words = positiveInt(scene.words)
      const bigSceneId = cleanText(scene.bigSceneId)
      const change = scene.change === 'none' || scene.change === 'small' || scene.change === 'big' ? scene.change : undefined
      const envQuota = nonNegativeInt(scene.envQuota)
      const beats = readSceneBeats(scene.beats)
      const hasFacts = Boolean(goal || conflict || turn || location || characters.length || props.length)
      const hasConstraints = Boolean(bigSceneId || change || envQuota !== undefined)

      return <li className="bp-scene" key={key}>
        <details open={openScenes.has(key)} onToggle={event => {
          const nextOpen = event.currentTarget.open
          setOpenScenes(current => {
            if (current.has(key) === nextOpen) return current
            const next = new Set(current)
            if (nextOpen) next.add(key)
            else next.delete(key)
            return next
          })
        }}>
          <summary className="bp-scene__summary">
            <span className="bp-scene__number" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
            <span className="bp-scene__heading">
              <span className="bp-scene__title">{title || t('panels:references.scene', { number: index + 1 })}</span>
              {location || words ? <span className="bp-scene__sub">
                {location ? <span>{location}</span> : null}
                {words ? <span>{t('panels:outlineTree.words', { count: words })}</span> : null}
              </span> : null}
            </span>
          </summary>
          <div className="bp-scene__body">
            {summary && summary !== title ? <p className="bp-scene__event">{summary}</p> : null}
            {hasFacts ? <dl className="bp-scene__facts">
              <Fact label={t('editors:chapterCard.sceneGoal')}>{goal}</Fact>
              <Fact label={t('editors:chapterCard.sceneConflict')}>{conflict}</Fact>
              <Fact label={t('editors:chapterCard.sceneTurn')}>{turn}</Fact>
              <Fact label={t('panels:storyTimeline.location')}>{location}</Fact>
              <Fact label={t('panels:storyRevision.participants')}>{characters.join(listSeparator)}</Fact>
              <Fact label={t('editors:chapterCard.sceneProps')}>{props.join(listSeparator)}</Fact>
            </dl> : null}
            {hasConstraints ? <div className="bp-scene__constraints">
              <span className="bp-scene__constraints-label">{t('editors:rehearsal.constraints')}</span>
              {bigSceneId ? <span className="bp-constraint">
                {t('panels:references.scene', { number: bigSceneId })}
              </span> : null}
              {change ? <span className="bp-constraint">
                {t('panels:sceneContinuity.' + change)}
              </span> : null}
              {envQuota !== undefined ? <span className="bp-constraint">
                {t('panels:sceneContinuity.quota', { count: envQuota })}
              </span> : null}
            </div> : null}
            {beats.length > 0 ? <div className="bp-beats">
              <h3 className="bp-beats__title">{t('panels:sceneBeats.title')}</h3>
              <ol className="bp-beats__list">
                {beats.map((beat, beatIndex) => <li className="bp-beat" key={beat.id}>
                  <span className="bp-beat__index" aria-hidden="true">{beatIndex + 1}</span>
                  <div className="bp-beat__main">
                    <div className="bp-beat__meta">
                      <span className="bp-beat__kind">{t('panels:sceneBeats.kinds.' + beat.kind)}</span>
                      {beat.words ? <span><span className="bp-beat__label">{t('panels:sceneBeats.words')}</span> {beat.words}</span> : null}
                      {beat.viewpoint ? <span><span className="bp-beat__label">{t('panels:storyRevision.fields.narrativePov')}</span> {beat.viewpoint}</span> : null}
                    </div>
                    {beat.visibleAction.trim() ? <p className="bp-beat__text">{beat.visibleAction}</p> : null}
                  </div>
                </li>)}
              </ol>
            </div> : null}
          </div>
        </details>
      </li>
    })}
  </ol>
}

export default function BlueprintSheet({ bp, onEdit }: { bp?: BlueprintData; onEdit?: () => void }) {
  const { t } = useTranslation(['panels', 'editors', 'common'])

  if (!bp) return <div className="bp-sheet bp-sheet--empty" role="status">
    <p>{t('panels:references.empty.blueprint')}</p>
  </div>

  const title = cleanText(bp.title)
  const role = cleanText(bp.role)
  const purpose = cleanText(bp.purpose)
  const keyEvents = cleanText(bp.keyEvents)
  const suspenseHook = cleanText(bp.suspenseHook)
  const userGuidance = cleanText(bp.userGuidance)
  const notes = cleanText(bp.notes)
  const chapterNumber = positiveInt(bp.chapterNumber)
  const wordsTarget = positiveInt(bp.wordsTarget)
  const tags = cleanList(bp.beatTags)
  const characters = cleanList(bp.characters)
  const scenes = Array.isArray(bp.scenes) ? bp.scenes.filter(isScene) : []
  const listSeparator = t('panels:storyTimeline.characterSeparator')

  return <div className="bp-sheet">
    <article className="bp-sheet__paper" aria-label={t('panels:references.tabs.blueprint')}>
      {onEdit && <button type="button" className="chapter-ref-action" onClick={onEdit}>
        <PenLine size={14} aria-hidden="true" />{t('common:edit')}
      </button>}
      <header className="bp-sheet__header">
        {chapterNumber ? <p className="bp-sheet__eyebrow">
          {t('editors:chapterCard.chapterNumber')}<span>{chapterNumber}</span>
        </p> : null}
        <h1 className="bp-sheet__title">{title || t('panels:outlineTree.noTitle')}</h1>
        {role || wordsTarget || tags.length || bp.status === 'stale' ? <div className="bp-sheet__meta">
          {role ? <span className="bp-sheet__meta-item">{role}</span> : null}
          {wordsTarget ? <span className="bp-sheet__meta-item bp-sheet__meta-item--budget">
            {t('panels:outlineTree.words', { count: wordsTarget })}
          </span> : null}
          {bp.status === 'stale' ? <span className="bp-sheet__meta-item bp-sheet__meta-item--stale">
            {t('panels:outlineTree.stale')}
          </span> : null}
          {tags.map(tag => <span className="bp-sheet__meta-item" key={tag}>{tag}</span>)}
        </div> : null}
      </header>

      <Section title={t('panels:storyRevision.fields.purpose')}>{purpose ? <p>{purpose}</p> : null}</Section>
      <Section title={t('panels:storyRevision.fields.keyEvents')}>{keyEvents ? <p>{keyEvents}</p> : null}</Section>
      {scenes.length > 0 ? <Section title={t('panels:outlineTree.scenes')}>
        <SceneTimeline key={String(bp.chapterNumber) + ':' + (cleanText(scenes[0]?.id) ?? 'first')} scenes={scenes} />
      </Section> : null}
      <Section title={t('panels:storyRevision.participants')}>
        {characters.length > 0 ? <p>{characters.join(listSeparator)}</p> : null}
      </Section>
      <Section title={t('panels:storyRevision.fields.suspenseHook')}>{suspenseHook ? <p>{suspenseHook}</p> : null}</Section>
      <Section title={t('panels:storyRevision.fields.userGuidance')}>{userGuidance ? <p>{userGuidance}</p> : null}</Section>
      <Section title={t('panels:storyRevision.fields.notes')}>{notes ? <p>{notes}</p> : null}</Section>
    </article>
  </div>
}
