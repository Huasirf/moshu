import type { ExperienceScene } from '../../shared/author-experience'
import type { BeatKind } from '../../shared/scene-beat'
import { formatWritingMaterial } from '../scene-writing-materials'
import type { ChapterInfo } from './chapter-workflow'

const beatKinds: Record<BeatKind, string> = {
  action: '行动', dialogue: '对白', setting: '场景', thought: '心理',
  memory: '回忆', transition: '过渡',
}

const endingBoundary = (guidance?: string, hook?: string) => [
  '只写本场明确安排的动作，只披露当前视角和节拍允许的信息。',
  guidance?.trim() && '作者要求：' + guidance.trim().slice(0, 560),
  hook?.trim() && '本章既定收尾：' + hook.trim().slice(0, 530),
].filter(Boolean).join('\n')

/** Accepts the writer's material projection, never the unfiltered library or event cards. */
export function projectExperienceScenes(chapter: ChapterInfo): ExperienceScene[] {
  const sharedFacts = (chapter.assetRefs ?? []).map(formatWritingMaterial)
  const scenes = chapter.scenes ?? []
  const facts = (texts: string[]) => texts.map(text => text.trim().slice(0, 820)).filter(Boolean).slice(0, 18)

  if (!scenes.length) return [{
    id: 'chapter',
    goal: [chapter.title, chapter.purpose, chapter.keyEvents].filter(Boolean).join('\n').trim().slice(0, 1600) || '按本章章纲推进',
    visibleFacts: facts([...(chapter.characters ?? []), ...sharedFacts]),
    endingBoundary: endingBoundary(chapter.userGuidance, chapter.suspenseHook),
  }]

  return scenes.slice(0, 20).map((scene, index) => {
    const beats = scene.beats ?? []
    const viewpoint = [...new Set(beats.map(beat => beat.viewpoint.trim()).filter(Boolean))].join('、').slice(0, 150)
    const kind = [...new Set(beats.map(beat => beatKinds[beat.kind]))].join('、')
    const goal = [
      scene.goal || scene.title,
      scene.conflict && '场景冲突：' + scene.conflict,
      scene.turn && '既定转折：' + scene.turn,
    ].filter(Boolean).join('\n').trim().slice(0, 1600)
    return {
      id: 'scene-' + (index + 1),
      goal: goal || '按本场章纲推进',
      ...(viewpoint ? { viewpoint } : {}),
      ...(kind ? { kind } : {}),
      visibleFacts: facts([
        ...beats.map(beat => beat.visibleAction),
        ...(scene.materials ?? []),
        ...(scene.location ? ['地点：' + scene.location] : []),
        ...(scene.characters ?? []),
        ...(scene.props ?? []),
        ...sharedFacts,
      ]),
      endingBoundary: endingBoundary(chapter.userGuidance, index === scenes.length - 1 ? chapter.suspenseHook : undefined),
    }
  })
}
