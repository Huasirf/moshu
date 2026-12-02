import { EditorState, Transaction } from '@codemirror/state'
import { EditorView, type ViewUpdate } from '@codemirror/view'
import { create } from 'zustand'
import i18n from '../i18n'
import { useProjectStore } from '../stores/project-store'
import type { WorkflowContext } from '../stores/workflow-store'
import { platformProsePolicy } from './prompts/writing-policy'
import { loadBookStyle } from './prompts/book-style'
import { callLLMStandalone } from './workflows/commands/standalone-llm'
import { ipc } from './ipc-client'
import { parseDraftIdFromPath } from './editor-persistence'
import { projectChapterMaterials } from './scene-writing-materials'
import { openBookAuthor, writePersonaProse } from './author-core-client'

export type EditOperation = 'replace' | 'before' | 'after'
interface SourceOption { label: string; text: string }

interface SelectionTask {
  id: string
  view: EditorView
  projectPath?: string
  filePath?: string
  prose: boolean
  original: string
  from: number
  to: number
  operation: EditOperation
  instruction: string
  phase: 'editing' | 'generating' | 'ready' | 'error' | 'stale'
  result: string
  sources: SourceOption[]
  sourceIndex: number
  error?: string
  run?: WorkflowContext
}

export const useSelectionEdit = create<{ task: SelectionTask | null }>(() => ({ task: null }))
const current = () => useSelectionEdit.getState().task
function patchTask(patch: Partial<SelectionTask>) {
  const task = current()
  if (task) useSelectionEdit.setState({ task: { ...task, ...patch } })
}

export function closeSelectionEdit(view?: EditorView) {
  const task = current()
  if (!task || (view && task.view !== view)) return
  if (task.run) task.run.cancelled = true
  useSelectionEdit.setState({ task: null })
}

export function openSelectionEdit(view: EditorView, filePath: string | undefined, prose: boolean, instruction = '', operation: EditOperation = 'replace') {
  if (view.state.readOnly) return
  closeSelectionEdit()
  const { from, to } = view.state.selection.main
  const id = crypto.randomUUID()
  useSelectionEdit.setState({ task: {
    id, sources: [], sourceIndex: -1,
    view, projectPath: useProjectStore.getState().currentProject?.path, filePath, prose, from, to,
    original: view.state.sliceDoc(from, to), operation: from === to ? 'after' : operation,
    instruction, phase: 'editing', result: '',
  } })
  if (prose && filePath) void loadSelectionSources(filePath, id)
}

async function loadSelectionSources(filePath: string, id: string) {
  const draftId = parseDraftIdFromPath(filePath)
  if (draftId === null) return
  try {
    const meta = await ipc.invoke('db:draft-get-meta', draftId)
    if (!meta || current()?.id !== id) return
    const [bp, assets, rules] = await Promise.all([
      ipc.invoke('db:blueprint-get', meta.chapterNumber), ipc.invoke('db:asset-list'), ipc.invoke('db:rule-items-list'),
    ])
    if (current()?.id !== id) return
    const info = { chapterNumber: meta.chapterNumber, title: '', role: '', characters: [], purpose: '', keyEvents: '' }
    const scenes = projectChapterMaterials(info, bp, assets).scenes ?? []
    const sources: SourceOption[] = []
    for (const scene of scenes) {
      const materials = (scene.materials ?? []).join('\n')
      if (materials) sources.push({ label: scene.title, text: materials })
      for (const beat of scene.beats ?? []) {
        if (!beat.visibleAction) continue
        sources.push({ label: scene.title + ' · ' + beat.visibleAction, text: [
          beat.viewpoint && '视角：' + beat.viewpoint, '本拍可披露：' + beat.visibleAction,
        ].filter(Boolean).join('\n') })
      }
    }
    for (const rule of rules.filter(rule => rule.active && rule.body.trim())) {
      sources.push({ label: rule.code + ' · ' + rule.title, text: rule.title + '\n' + rule.body })
    }
    patchTask({ sources })
  } catch { /* The author can still edit using the text on screen. */ }
}

/** Only disjoint edits can move this anchor. Identical text elsewhere is never used as a replacement target. */
export function trackSelectionEdit(update: ViewUpdate) {
  const task = current()
  if (!task || task.view !== update.view || !update.docChanged || task.phase === 'stale') return
  if (update.changes.touchesRange(task.from, task.to)) {
    if (task.run) task.run.cancelled = true
    patchTask({ phase: 'stale', result: '', run: undefined })
  } else {
    patchTask({ from: update.changes.mapPos(task.from, 1), to: update.changes.mapPos(task.to, -1) })
  }
}

export function configureSelectionEdit(patch: { instruction?: string; operation?: EditOperation; sourceIndex?: number }) {
  const task = current()
  if (task && task.phase !== 'generating' && task.phase !== 'stale') {
    patchTask({ ...patch, phase: 'editing', result: '', error: undefined })
  }
}

function targetIsCurrent(task: SelectionTask) {
  return task.view.dom.isConnected && !task.view.state.facet(EditorState.readOnly) &&
    task.projectPath === useProjectStore.getState().currentProject?.path &&
    task.view.state.sliceDoc(task.from, task.to) === task.original
}

export async function generateSelectionEdit(modelId?: string) {
  const task = current()
  if (!task || task.phase === 'generating' || task.phase === 'stale' || !task.instruction.trim()) return
  if (!targetIsCurrent(task)) { patchTask({ phase: 'stale' }); return }
  const context: WorkflowContext = { data: {}, cancelled: false }
  patchTask({ phase: 'generating', run: context, result: '', error: undefined })
  try {
    const config = useProjectStore.getState().currentProject?.novelConfig
    const bookStyle = task.prose && config ? await loadBookStyle(config) : null
    if (context.cancelled) return
    const active = current()
    if (!active || active.run !== context || !targetIsCurrent(active)) {
      if (active?.run === context) patchTask({ phase: 'stale', run: undefined })
      return
    }
    const doc = active.view.state.doc
    const before = doc.sliceString(Math.max(0, active.from - 700), active.from)
    const after = doc.sliceString(active.to, Math.min(doc.length, active.to + 450))
    const scope = active.operation === 'before' ? '只返回在选段前插入的新文字。' :
      active.operation === 'after' ? '只返回在选段后插入的新文字。' : '只返回替换选段的完整新文字。'
    const system = [
      '你为作者编辑当前选段。使用原文的语言，遵守指定位置和边界，输出可以直接放回原文的文本。',
      task.prose && platformProsePolicy(), task.prose && config?.globalGuidance, bookStyle?.text,
      task.prose && config?.styleReference,
    ].filter(Boolean).join('\n\n')
    const reference = active.sources[active.sourceIndex]
    const prompt = [scope, '本次要求：' + active.instruction, reference ? '作者选择的本书参考：\n' + reference.text : '',
      '仅供衔接的上文：\n' + before, '选段（空选段表示光标）：\n' + active.original,
      '仅供衔接的下文：\n' + after].join('\n\n')
    const author = active.prose && active.projectPath ? await openBookAuthor(config?.authorCore, active.projectPath) : null
    const result = author
      ? await writePersonaProse(author, prompt, system, undefined, context)
      : await callLLMStandalone(prompt, system, { appendText: () => {} }, 'selection-edit', undefined, context, modelId)
    if (current()?.run !== context || context.cancelled) return
    if (!result.trim()) throw new Error(i18n.t('codeMirrorEditor.generateFailed', { ns: 'editors' }))
    patchTask({ result, phase: 'ready', run: undefined })
  } catch (error) {
    if (current()?.run === context && !context.cancelled) {
      patchTask({ phase: 'error', error: error instanceof Error ? error.message : String(error), run: undefined })
    }
  }
}

export function acceptSelectionEdit() {
  const task = current()
  if (task?.phase !== 'ready') return
  if (!targetIsCurrent(task)) { patchTask({ phase: 'stale' }); return }
  const from = task.operation === 'after' ? task.to : task.from
  const to = task.operation === 'before' ? task.from : task.to
  const doc = task.view.state.doc
  const insert = task.operation === 'after' && task.original && task.to === doc.lineAt(task.to).to ? '\n\n' + task.result :
    task.operation === 'before' && task.original && task.from === doc.lineAt(task.from).from ? task.result + '\n\n' : task.result
  closeSelectionEdit()
  task.view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length },
    annotations: Transaction.userEvent.of('input.selectionEdit') })
  task.view.focus()
}
