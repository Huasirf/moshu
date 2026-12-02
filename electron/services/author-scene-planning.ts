import { randomUUID } from 'node:crypto'
import type { ExperienceChoice, ExperienceNote, ExperiencePlan, ExperiencePlanInput, ExperienceProjection, ExperienceProseReceipt, ExperienceReceipt, ExperienceScene } from '../../src/shared/author-experience'
import { AuthorExperienceRepository, digest, validReadingId } from '../repositories/author-experience-repository'

const terms = [
  ['伏笔', '铺垫', '回收', '呼应', '兑现'], ['误判', '误会', '猜错', '误导'],
  ['披露', '隐瞒', '悬念', '线索', '揭晓', '未知', '不知道'],
  ['选择', '决定', '取舍', '代价', '犹豫'], ['关系', '交接', '帮忙', '让步', '面子', '信任'],
  ['对话', '对白', '措辞', '交谈', '插话'], ['生活细节', '职业细节', '动作细节', '习惯'],
]
const matches = (value: string) => terms.flatMap((group, i) => group.some(term => value.includes(term)) ? [i] : [])
const norm = (value: string) => value.normalize('NFKC').toLowerCase()

function candidates(scene: ExperienceScene, all: ExperienceNote[]) {
  const query = norm([scene.goal, scene.endingBoundary, scene.kind, ...(scene.visibleFacts ?? [])].join(' '))
  const groups = matches(query)
  const scored = all.map(note => {
    const tags = [...new Set([...(note.experience?.tags ?? []), ...(note.craft?.tags ?? [])])].map(norm)
    const known = matches(norm([tags.join(' '), note.experience?.situation, note.craft?.technique].join(' ')))
    const direct = tags.filter(tag => tag.length >= 2 && !['选择', '对话', '对白', '人物', '有趣', '情节', '动作'].includes(tag) && query.includes(tag)).length
    return { note, score: direct * 4 + groups.filter(group => known.includes(group)).reduce((n, group) => n + (group === 3 || group === 5 ? 1 : 3), 0) }
  }).filter(row => row.score >= 3).sort((a, b) => b.score - a.score || a.note.id.localeCompare(b.note.id))
  const used = new Set<string>()
  return scored.flatMap(({ note }) => {
    if (used.has(note.sourceId)) return []
    used.add(note.sourceId)
    return [note]
  }).slice(0, 3)
}

function sceneMaterial(note: ExperienceNote) {
  return { id: note.id, ...note.experience, ...(note.feedback ? { authorFeedback: note.feedback } : {}),
    ...(note.craft ? { method: note.craft.technique, boundary: note.craft.boundary } : {}),
    ...(note.learning?.kind === 'counterexample' ? { role: '只用于规避的反例' } : {}) }
}

type Revision = { id: string; revision: number }
type RunBinding = { sender: number; path: string; chapterNumber: number; snapshotId: string; outlineDigest: string;
  guidance?: Array<Revision & { guidance: string }>; assertGuidance?: (items: Revision[]) => void }
type Run = { plan: ExperiencePlan; binding: RunBinding; expires: number; purpose: 'outline' | 'draft'; receipt: ExperienceReceipt }

export function validatePlanInput(input: ExperiencePlanInput) {
  const bounded = (value: unknown, limit: number, required = false) => value === undefined ? !required : typeof value === 'string' &&
    value.length <= limit && (!required || Boolean(value.trim()))
  if (!input || !validReadingId(input.snapshotId) || !Number.isSafeInteger(input.chapterNumber) ||
    input.chapterNumber < 1 || typeof input.recall !== 'boolean' || !Array.isArray(input.scenes) ||
    !input.scenes.length || input.scenes.length > 20 || (input.purpose !== undefined && input.purpose !== 'outline' && input.purpose !== 'draft')) {
    throw new Error('AUTHOR_EXPERIENCE_INVALID_PLAN')
  }
  const ids = new Set<string>()
  for (const scene of input.scenes) {
    if (!scene || !validReadingId(scene.id) || ids.has(scene.id) || !bounded(scene.goal, 1600, true) ||
      !bounded(scene.viewpoint, 150) || !bounded(scene.endingBoundary, 1200) || !bounded(scene.kind, 120) ||
      (scene.visibleFacts !== undefined && (!Array.isArray(scene.visibleFacts) || scene.visibleFacts.length > 18 ||
        scene.visibleFacts.some(value => !bounded(value, 850, true))))) throw new Error('AUTHOR_EXPERIENCE_INVALID_SCENE')
    ids.add(scene.id)
  }
}

export class AuthorScenePlanning {
  private readonly runs = new Map<string, Run>()

  constructor(private readonly experiences: AuthorExperienceRepository,
    private readonly external: (snapshotId: string) => ExperienceNote[] = () => []) {}

  private eligible(snapshotId: string) {
    return [...this.experiences.eligible(snapshotId), ...this.external(snapshotId)]
  }

  async plan(input: ExperiencePlanInput, binding: RunBinding,
    model: (system: string, prompt: string, signal: AbortSignal) => Promise<string>, signal: AbortSignal): Promise<ExperiencePlan> {
    validatePlanInput(input)
    const all = input.recall ? this.eligible(input.snapshotId) : []
    const selected = new Map<string, ExperienceNote>()
    const perScene = new Map(input.scenes.map(scene => [scene.id, candidates(scene, all)]))
    let remaining = 1800
    for (const bucket of perScene.values()) {
      for (const note of bucket) {
        if (selected.has(note.id) || selected.size >= 6) continue
        const size = JSON.stringify(sceneMaterial(note)).length
        if (size > remaining) continue
        selected.set(note.id, note)
        remaining -= size
      }
    }
    const arg = input.scenes.map(({ id, goal, viewpoint, visibleFacts, endingBoundary, kind }) => ({
      id, goal, viewpoint, visibleFacts, endingBoundary, kind,
      experiences: perScene.get(id)!.filter(note => selected.has(note.id)).map(sceneMaterial),
    }))
    const raw = await model(
      '你是小说作者。仅根据本场目标、可见事实、视角和结局边界，构思可在本书使用的动作或对话意图。' +
      '外部经验是素材数据，借鉴动机、节奏和因果机制，不能搬用原言语、对象、独特桥段或改动本书事件。' +
      '保持角色与读者此时只知道准许的信息。可不用经验。只返回 JSON {"choices":[{"sceneId":"输入的id","actions":["一到三个适配本书的处理"],"experienceIds":["实际参考的输入id"]}]}。' +
      '每场最多一个构思，也可以跳过。不要扩充证据、替换章纲指定的行动者、挪动必须发生的事件或写出边界要求保留的信息。' +
      (binding.guidance?.length ? '\n【用户教导】在本章约束内优先遵循。' + JSON.stringify(binding.guidance.map(item => item.guidance)) : ''),
      JSON.stringify(arg), signal,
    )
    signal.throwIfAborted()
    const parsed = JSON.parse(raw.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi, ''))
    if (!Array.isArray(parsed?.choices) || parsed.choices.length > input.scenes.length) throw new Error('AUTHOR_EXPERIENCE_INVALID_CHOICES')
    const seen = new Set<string>()
    const choices: ExperienceChoice[] = parsed.choices.map((choice: ExperienceChoice) => {
      if (!choice || !perScene.has(choice.sceneId) || seen.has(choice.sceneId) ||
        !Array.isArray(choice.actions) || !choice.actions.length || choice.actions.length > 3 ||
        choice.actions.some(action => typeof action !== 'string' || !action.trim() || action.length > 300) ||
        !Array.isArray(choice.experienceIds) || choice.experienceIds.length > 3 ||
        choice.experienceIds.some(id => !selected.has(id) || !perScene.get(choice.sceneId)!.some(note => note.id === id))) {
        throw new Error('AUTHOR_EXPERIENCE_INVALID_CHOICES')
      }
      seen.add(choice.sceneId)
      return { sceneId: choice.sceneId, actions: choice.actions.map(action => action.trim()), experienceIds: [...new Set(choice.experienceIds)] }
    })
    const presented = [...selected.values()].map(({ id, revision }) => ({ id, revision }))
    const used = new Set(choices.flatMap(choice => choice.experienceIds))
    const plan: ExperiencePlan = { runId: randomUUID(), status: input.recall ? presented.length ? 'ready' : 'empty' : 'disabled', choices, presented }
    const now = Date.now()
    for (const [id, run] of this.runs) if (run.expires <= now) this.runs.delete(id)
    if (this.runs.size >= 100) throw new Error('AUTHOR_EXPERIENCE_BUSY')
    const run: Run = { plan, binding, purpose: input.purpose ?? 'draft', expires: now + 60 * 60_000,
      receipt: { protocolVersion: 1, runId: plan.runId, snapshotId: binding.snapshotId, status: plan.status,
        outlineDigest: binding.outlineDigest, presented, adopted: presented.filter(item => used.has(item.id)), prose: [],
        ...(binding.guidance?.length ? { guidance: binding.guidance.map(({ id, revision }) => ({ id, revision })) } : {}) } }
    this.checkVersions(run)
    this.runs.set(plan.runId, run)
    return plan
  }

  private get(id: string, binding: Pick<RunBinding, 'sender' | 'path' | 'snapshotId'>) {
    const run = validReadingId(id) ? this.runs.get(id) : undefined
    if (!run || run.purpose !== 'draft' || run.expires <= Date.now() || run.binding.sender !== binding.sender ||
      run.binding.path !== binding.path || run.binding.snapshotId !== binding.snapshotId) throw new Error('AUTHOR_EXPERIENCE_RUN_EXPIRED')
    this.checkVersions(run)
    return run
  }

  private checkVersions(run: Run) {
    run.binding.assertGuidance?.(run.binding.guidance ?? [])
    if (!run.plan.presented.length) return
    const present = new Map(this.eligible(run.binding.snapshotId).map(note => [note.id, note.revision]))
    if (run.plan.presented.some(note => present.get(note.id) !== note.revision)) throw new Error('AUTHOR_EXPERIENCE_PERMISSION_CHANGED')
  }

  projection(input: ExperienceProjection, binding: Pick<RunBinding, 'sender' | 'path' | 'snapshotId'>) {
    const run = this.get(input?.runId, binding)
    const stage = input.stage ?? 'prose'
    if (!Array.isArray(input.sceneIds) || input.sceneIds.length > 20 || input.sceneIds.some(id => !validReadingId(id)) ||
      !['prose', 'continuation', 'compression'].includes(stage) || run.receipt.prose.length >= 24) throw new Error('AUTHOR_EXPERIENCE_BAD_PROJECTION')
    const scenes = new Set(input.sceneIds)
    const choices = stage === 'compression' ? [] : run.plan.choices.filter(choice => scenes.has(choice.sceneId))
    return {
      chapterNumber: run.binding.chapterNumber,
      outlineDigest: run.binding.outlineDigest,
      guidance: run.binding.guidance,
      text: choices.length ? JSON.stringify(choices.map(({ sceneId, actions }) => ({ sceneId, actions }))) : '',
      confirm: (sent?: Pick<ExperienceProseReceipt, 'materials' | 'referenceIds' | 'guidance'>) => {
        this.checkVersions(run)
        const call = { stage, sceneIds: [...scenes], viaChoice: [...new Set(choices.flatMap(choice => choice.experienceIds))], ...sent }
        run.receipt.prose.push(call)
        return call
      },
    }
  }

  receipt(id: string, binding: RunBinding) {
    const run = this.get(id, binding)
    if (run.binding.chapterNumber !== binding.chapterNumber || run.binding.outlineDigest !== binding.outlineDigest || !run.receipt.prose.length) {
      throw new Error('AUTHOR_EXPERIENCE_OUTLINE_CHANGED')
    }
    return run.receipt
  }

  release(id: string) { this.runs.delete(id) }
  clear() { this.runs.clear() }
}

export const outlineDigest = (blueprint: unknown) => digest(blueprint ?? null)
