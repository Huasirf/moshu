import { useState, useEffect, useCallback, useId, useMemo, useRef } from 'react'
import {
  Save, BookOpen, RefreshCw, Plus, Trash2,
  Sparkles, PenLine, Layers, GitBranch, Clock,
  Search, X, ChevronDown, Ellipsis,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useProjectStore } from '../../stores/project-store'
import { useWorkflowStore, type WorkflowContext } from '../../stores/workflow-store'
import { useLayoutStore } from '../../stores/layout-store'
import { useEditorStore } from '../../stores/editor-store'
import { blueprintWorkspaceEditorId, registerWorkspaceFlusher } from '../../services/editor-autosave'
import { ipc } from '../../services/ipc-client'
import i18n from '../../i18n'
import {
  createDirectoryWorkflow,
  type ChapterBlueprint,
  type DirectoryWorkflowParams,
} from '../../services/workflows/directory-workflow'
import { guardDirectoryGeneration } from '../../services/workflow-guards'
import DirectoryConfigDialog from '../dialogs/DirectoryConfigDialog'
import StoryRehearsalDialog from '../dialogs/StoryRehearsalDialog'
import TimelineDialog from '../dialogs/TimelineDialog'
import { appendRehearsalGuidance } from '../../services/story-rehearsal'
import { markDownstreamBlueprintsStale } from '../../services/workflows/blueprint-staleness'
import { hasBlueprintContentChange } from '../../shared/blueprint-staleness'
import type { RehearsalSession } from '../../shared/rehearsal-session'
import { Button } from '../ui/Button'
import { Input } from '../ui/Input'
import { Textarea } from '../ui/Textarea'
import { Label } from '../ui/Label'
import { NativeSelect } from '../ui/NativeSelect'
import { cn } from '../../lib/utils'
import { toast } from '../ui/Toast'
import { confirm } from '../ui/Confirm'
import { globalEventBus } from '../../shared/event-bus'
import { EVENT_ASSET_FIELDS } from '../../shared/asset-event'
import { EXPERIENCE_CAPABILITY, type ExperiencePlan } from '../../shared/author-experience'
import type { SceneBeat } from '../../shared/scene-beat'
import { openBookAuthor, preparePersonaExperience, supportsExperience } from '../../services/author-core-client'
import { toChapterScenes } from '../../services/blueprint-scenes'
import { projectChapterMaterials } from '../../services/scene-writing-materials'
import { projectExperienceScenes } from '../../services/workflows/author-experience-planning'
import SceneBeatsEditor, { type SceneMaterialOption } from './SceneBeatsEditor'
import './chapter-plan-editor.css'

const ROLES = ['建置', '铺垫', '发展', '冲突', '高潮', '转折', '收尾']

const ROLE_LABELS: Record<string, string> = {
  '建置': 'chapterCard.roles.setup',
  '铺垫': 'chapterCard.roles.setupAlt',
  '发展': 'chapterCard.roles.development',
  '冲突': 'chapterCard.roles.conflict',
  '高潮': 'chapterCard.roles.climax',
  '转折': 'chapterCard.roles.turning',
  '收尾': 'chapterCard.roles.resolution',
}

function getRoleLabel(role: string): string {
  const key = ROLE_LABELS[role]
  return key ? i18n.t(key, { ns: 'editors' }) : role
}

/** 章节蓝图编辑器 */
export default function ChapterCardEditor({ fixedChapter }: { fixedChapter?: number } = {}) {
  const project = useProjectStore(s => s.currentProject)
  return <ChapterCardEditorSession key={project ? JSON.stringify([project.id, project.path, fixedChapter]) : 'closed'} fixedChapter={fixedChapter} />
}

function ChapterCardEditorSession({ fixedChapter }: { fixedChapter?: number }) {
  const { t } = useTranslation('editors')
  const currentProject = useProjectStore(s => s.currentProject)
  const projectId = currentProject?.id
  const projectPath = currentProject?.path
  const pinned = fixedChapter !== undefined
  const idPrefix = useId()
  const fieldId = (name: string) => `${pinned ? `${idPrefix}-` : ''}blueprint-${name}`
  // ✅ action 用 getState() 获取，不订阅 workflow store 高频更新
  const startWorkflow = useWorkflowStore.getState().startWorkflow
  const addLog = useWorkflowStore.getState().addLog
  const [blueprints, setBlueprints] = useState<ChapterBlueprint[]>([])
  const [selectedNumber, setSelectedNumber] = useState<number | null>(null)
  const [saving, setSaving] = useState(false)
  const pendingSave = useRef<Promise<boolean> | null>(null)
  const [query, setQuery] = useState('')
  const [openSceneKeys, setOpenSceneKeys] = useState<Record<string, boolean>>({})
  const [materialOptions, setMaterialOptions] = useState<SceneMaterialOption[]>([])
  useEffect(() => {
    let active = true
    if (projectPath) void Promise.all([ipc.invoke('db:asset-list'), ipc.invoke('db:character-get-all')]).then(([assets, characters]) => {
      if (!active) return
      const people = new Set((characters ?? []).map(c => c.name))
      setMaterialOptions([
        ...(characters ?? []).map(c => ({ type: 'character' as const, id: c.name, name: c.name, source: [c.appearance, c.background, c.personality, c.speechStyle].filter(Boolean).join('\n') })),
        ...(assets ?? []).filter(a => a.entityType !== 'character' || !people.has(a.name)).map(a => ({
          type: a.entityType, id: String(a.id), name: a.name, source: [a.summary, a.description,
            ...(a.entityType === 'event'
              ? EVENT_ASSET_FIELDS.map(field => {
                const value = a.typeData?.[field.key]
                return typeof value === 'string' && value.trim()
                  ? i18n.t(field.labelKey, { ns: 'panels' }) + ' · ' + value
                  : ''
              }).filter(Boolean)
              : Object.entries(a.typeData ?? {}).map(([key, value]) => key + ' · ' + (typeof value === 'object' ? JSON.stringify(value) : String(value)))),
          ].filter(Boolean).join('\n'),
        })),
      ])
    }).catch(() => { if (active) setMaterialOptions([]) })
    return () => { active = false }
  }, [projectPath])
  const [loading, setLoading] = useState(true)
  const [savedBlueprints, setSavedBlueprints] = useState<ChapterBlueprint[]>([])
  const [saveError, setSaveError] = useState('')
  const [generatedNotice, setGeneratedNotice] = useState('')
  const [rehearsalSessions, setRehearsalSessions] = useState(new Map<number, RehearsalSession>())
  const guidanceRef = useRef<HTMLTextAreaElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const moreRef = useRef<HTMLDetailsElement>(null)
  const loadRequest = useRef({ latest: 0 })
  const [focusGuidance, setFocusGuidance] = useState(false)
  const [deletedBlueprints, setDeletedBlueprints] = useState<ChapterBlueprint[]>([])
  const dirty = JSON.stringify(blueprints) !== JSON.stringify(savedBlueprints)
  // 下一个可写的章节号
  const [nextWriteChapter, setNextWriteChapter] = useState<number | null>(null)
  const filteredChapters = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const chapterNeedle = needle.replace(/^第/, '').replace(/章$/, '').trim()
    const byNumber = /^\d+$/.test(chapterNeedle)
    return blueprints.filter(bp => !needle
      || (byNumber && String(bp.chapterNumber).includes(chapterNeedle))
      || (bp.title || '').toLowerCase().includes(needle))
  }, [blueprints, query])
  const dirtyChapters = useMemo(() => {
    const savedByChapter = new Map(savedBlueprints.map(bp => [bp.chapterNumber, bp]))
    return new Set(
      blueprints
        .filter(bp => JSON.stringify(bp) !== JSON.stringify(savedByChapter.get(bp.chapterNumber)))
        .map(bp => bp.chapterNumber)
    )
  }, [blueprints, savedBlueprints])

  // 蓝图生成弹窗（替代原 inline 批量面板）
  const [showBlueprintDialog, setShowBlueprintDialog] = useState(false)
  const [showRehearsal, setShowRehearsal] = useState(false)
  const [showTimeline, setShowTimeline] = useState(false)
  const [experiencePreview, setExperiencePreview] = useState<{ baseline: ChapterBlueprint; plan: ExperiencePlan } | null>(null)
  const [experiencePending, setExperiencePending] = useState(false)
  const experienceRequest = useRef<WorkflowContext | null>(null)

  useEffect(() => () => {
    if (experienceRequest.current) experienceRequest.current.cancelled = true
  }, [selectedNumber])

  useEffect(() => {
    const closeOutside = (event: PointerEvent) => {
      const menu = moreRef.current
      if (menu?.open && event.target instanceof Node && !menu.contains(event.target)) menu.open = false
    }
    window.addEventListener('pointerdown', closeOutside)
    return () => window.removeEventListener('pointerdown', closeOutside)
  }, [])

  const loadBlueprints = useCallback(async () => {
    if (!projectId || !projectPath) return
    const requests = loadRequest.current
    const request = ++requests.latest
    const isCurrent = () => {
      const active = useProjectStore.getState().currentProject
      return request === requests.latest && active?.id === projectId && active.path === projectPath
    }
    setLoading(true)
    try {
      const [data, maxFinalized] = await Promise.all([
        fixedChapter === undefined ? ipc.invoke('db:blueprint-get-all', projectPath)
          : ipc.invoke('db:blueprint-get-all', projectPath, { start: fixedChapter, end: fixedChapter }),
        ipc.invoke('db:draft-get-max-finalized-chapter'),
      ])
      if (!isCurrent()) return
      const next = (maxFinalized ?? 0) + 1
      setBlueprints(data)
      setSavedBlueprints(data)
      setDeletedBlueprints([])
      setSaveError('')
      setSelectedNumber(previous => {
        if (fixedChapter !== undefined) return fixedChapter
        if (data.some(bp => bp.chapterNumber === previous)) return previous
        return data.find(bp => bp.chapterNumber === next)?.chapterNumber ?? data[0]?.chapterNumber ?? null
      })
      setNextWriteChapter(next)
    } catch {
      if (!isCurrent()) return
      addLog('error', i18n.t('chapterCard.readBlueprintFailed', { ns: 'editors' }))
      setSaveError(i18n.t('chapterCard.readBlueprintFailed', { ns: 'editors' }))
    } finally {
      if (isCurrent()) setLoading(false)
    }
  }, [projectId, projectPath, fixedChapter, addLog])

  useEffect(() => {
    let mounted = true
    const requests = loadRequest.current
    Promise.resolve().then(() => { if (mounted) loadBlueprints() })
    return () => {
      mounted = false
      requests.latest++
    }
  }, [loadBlueprints])

  useEffect(() => {
    if (!projectPath) return
    let latest = 0
    const updateProgress = () => {
      const request = ++latest
      void ipc.invoke('db:draft-get-max-finalized-chapter').then(maxFinalized => {
        if (request === latest && useProjectStore.getState().currentProject?.path === projectPath) {
          setNextWriteChapter((maxFinalized ?? 0) + 1)
        }
      }).catch(() => { /* Keep the last known chapter when the refresh fails. */ })
    }
    const stopFinalize = globalEventBus.on('FINALIZE_COMPLETE', updateProgress)
    const stopRefresh = globalEventBus.on('REFRESH_RESOURCE', ({ resources }) => {
      if (resources.includes('drafts') || resources.includes('all')) updateProgress()
    })
    return () => { latest++; stopFinalize(); stopRefresh() }
  }, [projectPath])

  // DR-09：大纲树 / 资产详情点击章节时，定位到对应蓝图
  const pendingFocusChapter = useEditorStore(s => s.pendingChapterFocus)
  useEffect(() => {
    if (pinned || pendingFocusChapter === null || loading) return
    if (blueprints.some(bp => bp.chapterNumber === pendingFocusChapter)) {
      setQuery('')
      setSelectedNumber(pendingFocusChapter)
      useEditorStore.getState().clearChapterFocus()
    } else if (blueprints.length > 0) {
      // 该章蓝图尚未生成：清掉请求，避免下次打开时误跳到无关章节
      useEditorStore.getState().clearChapterFocus()
    }
  }, [pendingFocusChapter, blueprints, loading, pinned])

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>('[data-chapter-active="true"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [selectedNumber, filteredChapters])

  // 监听工作流完成事件，如果蓝图生成完毕则自动刷新
  useEffect(() => {
    return globalEventBus.on('WORKFLOW_COMPLETE', (payload) => {
      if (payload.type === 'directory' || payload.type === 'plan_scenes') {
        if (dirty) {
          toast.warning(t('rehearsal.externalBlueprintChange'))
          return
        }
        loadBlueprints()
      }
    })
  }, [loadBlueprints, dirty, t])

  useEffect(() => globalEventBus.on('BLUEPRINTS_UPDATED', payload => {
    if (payload.projectPath !== projectPath) return
    setGeneratedNotice(t(dirty ? 'chapterCard.generatedPending' : 'chapterCard.generatedVisible', { count: payload.count }))
    if (!dirty) void loadBlueprints()
  }), [projectPath, dirty, loadBlueprints, t])

  useEffect(() => globalEventBus.on('STORY_REVISED', payload => {
    if (payload.projectPath !== projectPath || !payload.revision.changes.some(c => c.kind === 'blueprint')) return
    if (dirty) { toast.warning(t('rehearsal.externalBlueprintChange')); return }
    void loadBlueprints()
  }), [projectPath, dirty, loadBlueprints, t])

  useEffect(() => globalEventBus.on('REFRESH_RESOURCE', ({ resources }) => {
    if (!resources.includes('blueprints') || dirty || pendingSave.current) return
    void loadBlueprints()
  }), [dirty, loadBlueprints])

  const selected = blueprints.find(bp => bp.chapterNumber === selectedNumber) ?? null
  const nextBlueprint = blueprints.find(bp => bp.chapterNumber === nextWriteChapter)
  const selectedChapter = selected?.chapterNumber
  const rememberSession = useCallback((session: RehearsalSession) => {
    if (selectedChapter !== undefined) setRehearsalSessions(prev => new Map(prev).set(selectedChapter, session))
  }, [selectedChapter])
  const selectedDirty = selectedChapter !== undefined && dirtyChapters.has(selectedChapter)

  useEffect(() => {
    if (!showRehearsal && focusGuidance) {
      // Wait until the modal's focus restoration finishes.
      const timer = setTimeout(() => { guidanceRef.current?.focus(); guidanceRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' }); setFocusGuidance(false) }, 350)
      return () => clearTimeout(timer)
    }
  }, [showRehearsal, focusGuidance])

  const reload = async () => {
    if (dirty && !await confirm(t('chapterCard.reloadUnsaved'), { confirmText: t('chapterCard.discardReload') })) return
    await loadBlueprints()
  }

  const commit = useCallback(async (items: ChapterBlueprint[], deleted: number[]) => {
    if (!projectPath || useProjectStore.getState().currentProject?.path !== projectPath) throw new Error('PROJECT_CHANGED')
    const result = await ipc.invoke('db:blueprint-commit', items, deleted, savedBlueprints, projectPath)
    if (!result.success) throw new Error(result.error?.includes('BLUEPRINT_CONFLICT') ? t('chapterCard.saveConflict') : result.error || 'SAVE_FAILED')
  }, [projectPath, savedBlueprints, t])

  /**
   * 大纲联动（P2-6）：上游章节的结构字段改动后，把区间内的下游蓝图标记为 stale。
   * 只打标记不重写内容；下游章节仍需手动「按进度刷新蓝图」。
   */
  const markDownstreamStale = useCallback(async (edited: ChapterBlueprint[]) => {
    if (!projectPath) return
    const structural = edited.filter(bp => {
      const before = savedBlueprints.find(saved => saved.chapterNumber === bp.chapterNumber)
      return hasBlueprintContentChange(before, bp)
    })
    if (structural.length === 0) return

    const marked = new Set<number>()
    for (const bp of structural) {
      try {
        const chapters = await markDownstreamBlueprintsStale(bp.chapterNumber, { projectPath })
        chapters.forEach(n => marked.add(n))
      } catch (error) {
        // 标记失败不影响蓝图保存本身
        console.warn('[blueprint-staleness] 下游标记失败:', error)
      }
    }
    if (marked.size > 0) {
      const chapters = Array.from(marked).sort((a, b) => a - b).join(', ')
      toast.info(t('chapterCard.downstreamStale', { chapters }))
    }
  }, [projectPath, savedBlueprints, t])

  /** 更新选中章节蓝图的字段 */
  const updateField = <K extends keyof ChapterBlueprint>(key: K, value: ChapterBlueprint[K]) => {
    setBlueprints(prev =>
      prev.map(bp => bp.chapterNumber === selectedNumber ? { ...bp, [key]: value } : bp)
    )
  }

  /** 保存当前章节蓝图 */
  const handleSaveOne = async () => {
    if (!currentProject || !selected) return
    setSaving(true)
    setSaveError('')
    try {
      await commit([selected], [])
      setSavedBlueprints(previous => {
        const saved = previous.filter(bp => bp.chapterNumber !== selected.chapterNumber)
        return [...saved, selected].sort((a, b) => a.chapterNumber - b.chapterNumber)
      })
      addLog('info', t('chapterCard.blueprintSaved', { chapter: selected.chapterNumber }))
      toast.success(t('chapterCard.blueprintSaved', { chapter: selected.chapterNumber }))
      await markDownstreamStale([selected])
      globalEventBus.emit('REFRESH_RESOURCE', { resources: ['blueprints'] })
    } catch (error) {
      setSaveError(t('rehearsal.saveFailed', { message: String(error) }))
    } finally {
      setSaving(false)
    }
  }

  /**
   * 按当前剧情进度刷新本章蓝图（滚动蓝图手动入口）
   * 蓝图由命令内部写回数据库，完成后重新加载列表以显示新内容。
   *
   * 刷新会用 AI 结果覆盖标题、主角小目标、实质冲突与转折、出场角色与悬念钩子，
   * 且不可撤销，因此一律先确认——手写蓝图被静默改写的代价远高于多点一次确认。
   * 「作者微创意指导」与已回填的章节要点会被保留。
   */
  const handleRefreshBlueprint = async () => {
    if (!currentProject || !selected) return
    if (dirty) {
      toast.warning(t('chapterCard.saveBeforeGeneration'))
      return
    }
    const ok = await confirm(t('chapterCard.refreshBlueprintConfirm', { chapter: selected.chapterNumber }), {
      title: t('chapterCard.refreshBlueprint'), confirmText: t('chapterCard.refreshBlueprintAction'),
    })
    if (!ok) return
    const { createRefreshBlueprintWorkflow } = await import('../../services/workflows/chapter-workflow')
    if (useProjectStore.getState().currentProject?.path !== projectPath) return
    startWorkflow(createRefreshBlueprintWorkflow(selected.chapterNumber), false)
  }

  /** 批量提交改动与删除。 */
  const handleSaveAll = useCallback(() => {
    if (pendingSave.current) return pendingSave.current
    const save = async () => {
      if (!projectPath) return false
      setSaving(true)
      setSaveError('')
      try {
        const changed = blueprints.filter(bp => JSON.stringify(bp) !== JSON.stringify(savedBlueprints.find(saved => saved.chapterNumber === bp.chapterNumber)))
        const deleted = savedBlueprints.filter(bp => !blueprints.some(current => current.chapterNumber === bp.chapterNumber)).map(bp => bp.chapterNumber)
        await commit(changed, deleted)
        setSavedBlueprints(blueprints)
        setDeletedBlueprints([])
        addLog('info', fixedChapter === undefined ? t('chapterCard.allBlueprintsSaved', { count: blueprints.length })
          : t('chapterCard.blueprintSaved', { chapter: fixedChapter }))
        await markDownstreamStale(changed)
        globalEventBus.emit('REFRESH_RESOURCE', { resources: ['blueprints'] })
        return true
      } catch (error) {
        setSaveError(t('rehearsal.saveFailed', { message: String(error) }))
        return false
      } finally {
        setSaving(false)
      }
    }
    const running = save()
    pendingSave.current = running
    void running.then(() => { pendingSave.current = null })
    return running
  }, [projectPath, fixedChapter, blueprints, savedBlueprints, commit, addLog, t, markDownstreamStale])

  useEffect(() => {
    if (!projectPath) return
    return registerWorkspaceFlusher(blueprintWorkspaceEditorId(projectPath, fixedChapter), async () => {
      if ((dirty || pendingSave.current) && !await handleSaveAll()) throw new Error('BLUEPRINT_SAVE_FAILED')
    })
  }, [projectPath, fixedChapter, dirty, handleSaveAll])

  /** 新建空章节 */
  const handleAddChapter = () => {
    const maxNum = [...blueprints, ...savedBlueprints, ...deletedBlueprints].reduce((m, b) => Math.max(m, b.chapterNumber), 0)
    const newBlueprint: ChapterBlueprint = {
      chapterNumber: maxNum + 1,
      title: '',
      role: '发展',
      purpose: '',
      keyEvents: '',
      characters: [],
      suspenseHook: '',
      userGuidance: '',
      notes: '',
      notesUpdatedAt: '',
    }
    setQuery('')
    setBlueprints(prev => [...prev, newBlueprint])
    setSelectedNumber(newBlueprint.chapterNumber)
  }

  /** 删除选中章节 */
  const handleDeleteChapter = async () => {
    if (!selected) return
    const index = blueprints.indexOf(selected)
    const ok = await confirm(t('chapterCard.deleteConfirmText', { chapter: selected.chapterNumber }), {
      title: t('chapterCard.deleteConfirmTitle'),
      confirmText: t('chapterCard.deleteConfirm'),
      danger: true,
    })
    if (!ok) return
    setDeletedBlueprints(prev => [...prev, selected])
    const newList = blueprints.filter(bp => bp.chapterNumber !== selected.chapterNumber)
    setBlueprints(newList)
    setSelectedNumber(newList[Math.max(0, index - 1)]?.chapterNumber ?? null)
  }

  /** 触发蓝图批量生成（来自 DirectoryConfigDialog 的确认回调） */
  const handleBatchGenerate = async (params: DirectoryWorkflowParams) => {
    if (!currentProject) return
    if (dirty) {
      toast.warning(t('chapterCard.saveBeforeGeneration'))
      return
    }

    // 前置校验：故事架构是否就绪
    const guard = await guardDirectoryGeneration()
    if (!guard.ok) {
      // 校验失败：阻断并提示
      addLog('error', t('chapterCard.guardFailed', { message: guard.message }))
      toast.warning(t('chapterCard.cannotStart', { message: guard.message }))
      return
    }
    if (guard.message) {
      // 有警告但允许继续：弹出确认
      const yes = await confirm(t('chapterCard.guardWarning', { message: guard.message }), {
        title: t('chapterCard.guardWarningTitle'),
        confirmText: t('chapterCard.continueGeneration'),
      })
      if (!yes) return
    }

    if (useProjectStore.getState().currentProject?.path !== projectPath) return
    startWorkflow(createDirectoryWorkflow(params))
    addLog('info', t('chapterCard.workflowStarted'))
  }

  /**
   * 写作此章 — 将当前蓝图信息注入创作弹窗
   * 支持指定章节（默认为当前选中章）
   */
  const handleWriteChapter = (bp: ChapterBlueprint) => {
    if (dirtyChapters.has(bp.chapterNumber)) {
      toast.warning(t('chapterCard.saveBeforeWriting', { chapter: bp.chapterNumber }))
      return
    }
    // 通过 layout-store openChapterCreation 传递预填参数，替代 window.dispatchEvent
    useLayoutStore.getState().openChapterCreation({
      chapterNumber: bp.chapterNumber,
      title: bp.title,
      role: bp.role,
      purpose: bp.purpose,
      keyEvents: bp.keyEvents,
      characters: bp.characters.join('、'),
      userGuidance: bp.userGuidance || '',
      wordsTarget: bp.wordsTarget || undefined,
    })
  }

  /** 按当前蓝图拆解场景（结果写回蓝图，完成后自动刷新；有未保存改动时先提示保存） */
  const handlePlanScenes = async () => {
    if (!currentProject || !selected) return
    if (dirty) {
      toast.warning(t('chapterCard.scenePlanDirty'))
      return
    }
    if ((selected.scenes?.length ?? 0) > 0) {
      const ok = await confirm(t('chapterCard.scenePlanOverwriteText'), {
        title: t('chapterCard.scenePlanOverwriteTitle'),
        confirmText: t('chapterCard.scenePlanGenerate'),
      })
      if (!ok) return
    }
    const { createPlanScenesWorkflow } = await import('../../services/workflows/chapter-workflow')
    if (useProjectStore.getState().currentProject?.path !== projectPath) return
    startWorkflow(createPlanScenesWorkflow(selected), false)
  }

  const bookAuthor = currentProject?.novelConfig.authorCore
  const canPlanExperience = bookAuthor?.mode === 'persona' && bookAuthor.runtime === 'internal' &&
    bookAuthor.snapshot?.capabilities.includes(EXPERIENCE_CAPABILITY)
  const requestExperienceProposal = async () => {
    if (!selected || !projectPath || experienceRequest.current) return
    if (dirty) {
      toast.warning(t('chapterCard.scenePlanDirty'))
      return
    }
    const context: WorkflowContext = { data: {}, cancelled: false }
    experienceRequest.current = context
    setExperiencePending(true)
    setExperiencePreview(null)
    try {
      const author = await openBookAuthor(bookAuthor, projectPath)
      if (!supportsExperience(author)) return
      const assets = await ipc.invoke('db:asset-list')
      const chapter = projectChapterMaterials({ ...selected, scenes: toChapterScenes(selected.scenes), assetRefs: undefined }, selected, assets)
      const plan = await preparePersonaExperience(author, {
        chapterNumber: selected.chapterNumber,
        recall: true,
        scenes: projectExperienceScenes(chapter),
        purpose: 'outline',
      }, context)
      if (context.cancelled) return
      if (plan.choices.length) setExperiencePreview({ baseline: selected, plan })
      else toast.info(t('chapterCard.experienceEmpty'))
    } catch {
      if (!context.cancelled && useProjectStore.getState().currentProject?.path === projectPath) toast.error(t('chapterCard.experienceFailed'))
    } finally {
      experienceRequest.current = null
      setExperiencePending(false)
    }
  }

  const applyExperienceProposal = () => {
    if (!experiencePreview || selected !== experiencePreview.baseline) return
    const choices = new Map(experiencePreview.plan.choices.map(choice => [choice.sceneId, choice.actions]))
    const proposedBeats = (actions: string[]): SceneBeat[] => actions.map(visibleAction => ({
      id: crypto.randomUUID(), kind: 'action', viewpoint: '', visibleAction,
    }))
    const existing = selected.scenes ?? []
    if (existing.length) {
      updateField('scenes', existing.map((scene, index) => {
        const actions = choices.get('scene-' + (index + 1))
        if (!actions?.length) return scene
        const beats = scene.beats ?? []
        return { ...scene, planOrigin: 'author', beats: [...beats.slice(0, -1), ...proposedBeats(actions), ...beats.slice(-1)] }
      }))
    } else {
      const actions = choices.get('chapter')
      if (!actions?.length) return
      updateField('scenes', [{
        id: crypto.randomUUID(),
        title: selected.title || t('chapterCard.sceneNewTitle'),
        goal: selected.purpose || selected.keyEvents,
        words: selected.wordsTarget || currentProject?.novelConfig.wordsPerChapter || 2000,
        planOrigin: 'author',
        beats: proposedBeats(actions),
      }])
    }
    setExperiencePreview(null)
  }

  const openBlueprintGenerator = () => {
    if (dirty) toast.warning(t('chapterCard.saveBeforeGeneration'))
    else setShowBlueprintDialog(true)
  }

  const runMenuAction = (action: () => void) => {
    const menu = moreRef.current
    if (menu) {
      menu.open = false
      menu.querySelector('summary')?.focus()
    }
    action()
  }

  if (loading && currentProject) {
    return (
      <div className="flex items-center justify-center h-full gap-2" style={{ color: 'var(--color-text-muted)' }}>
        <RefreshCw size={16} className="animate-spin" /> {t('chapterCard.loadingBlueprints')}
      </div>
    )
  }

  if (!currentProject) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-3 opacity-40">
        <BookOpen size={36} />
        <span className="text-sm">{t('chapterCard.openProjectFirst')}</span>
      </div>
    )
  }

  const writerLabel = currentProject.novelConfig.authorCore?.mode === 'persona'
    ? t('writingWorkspace.author', { ns: 'sidebar' })
    : t('authorCore.modeStandard')
  const writeBlueprint = pinned ? (selected?.chapterNumber === nextWriteChapter ? selected : null) : nextBlueprint

  return (
    <div className="chapter-plan-editor">
      <header className="chapter-plan-toolbar">
        <div className="chapter-plan-toolbar__heading">
          <h2>{pinned ? t('chapterCard.chapterIdentifier', { chapter: fixedChapter }) : t('chapterCard.title')}</h2>
          {writeBlueprint && <span>{t('chapterCard.defaultWriter', { name: writerLabel })}</span>}
        </div>
        <div className="chapter-plan-toolbar__actions">
          {writeBlueprint && <Button variant="ai" size="sm" disabled={saving} onClick={() => handleWriteChapter(writeBlueprint)}>
            <PenLine size={14} aria-hidden="true" />{t('chapterCard.writeChapter', { chapter: writeBlueprint.chapterNumber })}
          </Button>}
          {!pinned && <Button
            variant={nextBlueprint ? 'outline' : 'ai'}
            size="sm"
            disabled={saving}
            onClick={openBlueprintGenerator}
            title={t('chapterCard.aiGenerateBlueprintTooltip')}
          >
            <Sparkles size={14} aria-hidden="true" />
            {t('chapterCard.aiGenerateBlueprint')}
          </Button>}
          {!pinned && blueprints.length > 0 && <Button variant="ghost" size="sm" disabled={saving} onClick={() => {
            if (dirty) toast.warning(t('chapterCard.saveBeforeGeneration'))
            else useLayoutStore.getState().openBatchGenerate()
          }}>
            <Layers size={14} aria-hidden="true" />{t('chapterCard.batchWrite')}
          </Button>}
          {dirty && <Button variant="outline" size="sm" onClick={handleSaveAll} disabled={saving}>
            <Save size={14} aria-hidden="true" />{t(saving ? 'chapterCard.saving' : pinned ? 'chapterCard.saveCurrent' : 'chapterCard.saveAll')}
          </Button>}
        </div>
        <details className="chapter-plan-more" ref={moreRef}
          onKeyDown={event => {
            if (event.key !== 'Escape' || !event.currentTarget.open) return
            event.preventDefault()
            event.stopPropagation()
            event.currentTarget.open = false
            event.currentTarget.querySelector('summary')?.focus()
          }}
          onBlur={event => {
            if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false
          }}>
          <summary className="workbench-icon" aria-label={t('chapterCard.moreActions')} title={t('chapterCard.moreActions')}>
            <Ellipsis size={17} aria-hidden="true" />
          </summary>
          <div className="chapter-plan-more__actions">
            <button type="button" disabled={saving} onClick={() => runMenuAction(() => void reload())}>
              <RefreshCw size={14} aria-hidden="true" />{t('chapterCard.reload')}
            </button>
            {selectedDirty && dirtyChapters.size + deletedBlueprints.length > 1 &&
              <button type="button" disabled={saving} onClick={() => runMenuAction(() => void handleSaveOne())}>
                <Save size={14} aria-hidden="true" />{t('chapterCard.saveCurrent')}
              </button>}
            {selected && <>
              <button type="button" data-tour="rehearsal" disabled={saving} onClick={() => runMenuAction(() => setShowRehearsal(true))}>
                <GitBranch size={14} aria-hidden="true" />{t('rehearsal.title')}
              </button>
              <button type="button" onClick={() => runMenuAction(() => useLayoutStore.getState().openReference('timeline'))}>
                <Clock size={14} aria-hidden="true" />{t('chapterCard.viewTimeline')}
              </button>
              <button type="button" disabled={saving} onClick={() => runMenuAction(() => setShowTimeline(true))}>
                <Clock size={14} aria-hidden="true" />{t('chapterCard.editTimeline')}
              </button>
              {nextWriteChapter !== null && selected.chapterNumber >= nextWriteChapter &&
                <button type="button" disabled={saving} onClick={() => runMenuAction(() => void handleRefreshBlueprint())}>
                  <RefreshCw size={14} aria-hidden="true" />{t('chapterCard.refreshBlueprint')}
                </button>}
              {!pinned && <button type="button" className="chapter-plan-more__danger" disabled={saving} onClick={() => runMenuAction(() => void handleDeleteChapter())}>
                <Trash2 size={14} aria-hidden="true" />{t('chapterCard.deleteConfirmTitle')}
              </button>}
            </>}
          </div>
        </details>
      </header>

      {saveError && <p role="alert" className="chapter-plan-notice chapter-plan-notice--error">{saveError}</p>}
      {generatedNotice && <div role="status" className="chapter-plan-notice">
        <span>{generatedNotice}</span>
        {dirty && <Button variant="outline" size="sm" onClick={() => void reload()}>{t('chapterCard.viewGenerated')}</Button>}
      </div>}
      {deletedBlueprints.length > 0 && <div role="status" className="chapter-plan-notice">
        <span>{t('chapterCard.pendingDelete', { count: deletedBlueprints.length })}</span>
        <Button variant="outline" size="sm" disabled={saving} onClick={() => {
          if (!selected) setSelectedNumber(deletedBlueprints[0]?.chapterNumber ?? null)
          setBlueprints(prev => [...prev, ...deletedBlueprints].sort((a, b) => a.chapterNumber - b.chapterNumber))
          setDeletedBlueprints([])
        }}>{t('chapterCard.undoDelete')}</Button>
      </div>}

      {showBlueprintDialog && <DirectoryConfigDialog
        isOpen
        onClose={() => setShowBlueprintDialog(false)}
        existingCount={savedBlueprints.length}
        onConfirm={handleBatchGenerate}
      />}
      {selected && <StoryRehearsalDialog
        key={selected.chapterNumber}
        project={currentProject}
        blueprint={selected}
        isOpen={showRehearsal}
        session={rehearsalSessions.get(selected.chapterNumber)}
        onSessionChange={rememberSession}
        onClose={() => setShowRehearsal(false)}
        onAdopt={(guidance, original) => {
          const activeProject = useProjectStore.getState().currentProject
          if (activeProject?.id !== currentProject.id || activeProject.path !== currentProject.path ||
              JSON.stringify(selected) !== JSON.stringify(original)) return false
          setBlueprints(prev => prev.map(bp => bp.chapterNumber === selected.chapterNumber ? appendRehearsalGuidance(bp, guidance) : bp))
          setFocusGuidance(true)
          toast.success(t('rehearsal.adopted'))
          return true
        }}
      />}

      <TimelineDialog
        open={showTimeline}
        onClose={() => setShowTimeline(false)}
        initialChapter={selected?.chapterNumber}
      />

      <div className="chapter-plan-body" data-empty={blueprints.length === 0 || undefined} data-pinned={pinned || undefined}>
        {!pinned && <aside className="chapter-plan-directory" aria-label={t('chapterCard.directory')}>
          <div className="chapter-plan-directory__head">
            <div className="chapter-plan-directory__heading">
              <span className="chapter-plan-directory__title">{t('chapterCard.directory')}</span>
              <span className="chapter-plan-directory__count">{t('chapterCard.chapterCount', { count: blueprints.length })}</span>
            </div>
            <Button type="button" variant="ghost" size="sm" className="chapter-plan-directory__add"
              aria-label={t('chapterCard.newChapter')} disabled={saving} onClick={handleAddChapter}>
              <Plus size={14} aria-hidden="true" />{t('chapterCard.addChapter')}
            </Button>
          </div>
          {blueprints.length > 0 && <div className="chapter-plan-search">
            <Search size={13} aria-hidden="true" />
            <Input
              type="search"
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder={`${t('chapterCard.chapterNumber')} / ${t('chapterCard.chapterTitleLabel')}`}
              aria-label={`${t('chapterCard.chapterNumber')} / ${t('chapterCard.chapterTitleLabel')}`}
              className="chapter-plan-search__input"
              spellCheck={false}
            />
            {query && (
              <button
                type="button"
                className="chapter-plan-search__clear"
                onClick={() => setQuery('')}
                aria-label={t('close', { ns: 'common' })}
                title={t('close', { ns: 'common' })}
              >
                <X size={12} />
              </button>
            )}
          </div>}
          {blueprints.length > 0 && (filteredChapters.length === 0 ? (
            <div className="chapter-plan-directory__empty">
              {t('noItems', { ns: 'common' })}
            </div>
          ) : (
            <div className="chapter-plan-directory__list" ref={listRef}>
              {filteredChapters.map(bp => {
                const active = selectedNumber === bp.chapterNumber
                return (
                  <button
                    type="button"
                    aria-pressed={active}
                    data-chapter-active={active ? 'true' : undefined}
                    key={bp.chapterNumber}
                    className={cn('chapter-plan-item', active && 'is-selected')}
                    title={t('chapterCard.chapterTitle', {
                      chapter: bp.chapterNumber,
                      title: bp.title || t('chapterCard.unnamed'),
                    })}
                    onClick={() => setSelectedNumber(bp.chapterNumber)}
                  >
                    <span className="chapter-plan-item__number">{bp.chapterNumber}</span>
                    <span className="chapter-plan-item__body">
                      <span className="chapter-plan-item__title">{bp.title || t('chapterCard.unnamed')}</span>
                      <span className="chapter-plan-item__meta">
                        <span>{getRoleLabel(bp.role)}</span>
                        {bp.status === 'stale' && <span className="chapter-plan-item__stale">{t('chapterCard.stale')}</span>}
                      </span>
                    </span>
                    {dirtyChapters.has(bp.chapterNumber) && (
                      <span className="chapter-plan-item__dirty" title={t('chapterCard.unsaved')} aria-hidden="true" />
                    )}
                  </button>
                )
              })}
            </div>
          ))}
        </aside>}
        <section className="chapter-plan-document" inert={saving} aria-label={selected ? t('chapterCard.chapterTitle', { chapter: selected.chapterNumber, title: selected.title || t('chapterCard.unnamed') }) : t('chapterCard.title')}>
          {selected ? (() => {
            const scenes = selected.scenes ?? []
            const budget = scenes.reduce((sum, scene) => sum + (Number(scene.words) || 0), 0)
            const target = selected.wordsTarget || currentProject?.novelConfig.wordsPerChapter || 2000
            const updateScene = (index: number, patch: Partial<NonNullable<typeof scenes>[number]>) => {
              updateField('scenes', scenes.map((scene, i) => (i === index ? { ...scene, ...patch, planOrigin: 'author' } : scene)))
            }
            const splitList = (value: string) => value.split(/[,，、\s]+/).filter(Boolean)
            return (
              <div className="chapter-plan-document__inner">
                <header className="chapter-plan-chapter">
                  <div className="chapter-plan-chapter__meta">
                    <span>{t('chapterCard.chapterIdentifier', { chapter: selected.chapterNumber })}</span>
                    {selected.status === 'stale' && <span className="chapter-plan-item__stale">{t('chapterCard.stale')}</span>}
                    {selectedDirty && <span className="chapter-plan-chapter__dirty">{t('chapterCard.unsaved')}</span>}
                  </div>
                  <Input id={fieldId('title')} className="chapter-plan-title-input" value={selected.title}
                    onChange={e => updateField('title', e.target.value)} placeholder={t('chapterCard.chapterTitlePlaceholder')}
                    aria-label={t('chapterCard.chapterTitleLabel')} />
                  <div className="chapter-plan-fields chapter-plan-chapter__fields">
                    <div className="chapter-plan-field">
                      <Label htmlFor={fieldId('role')}>{t('chapterCard.chapterRole')}</Label>
                      <NativeSelect id={fieldId('role')} value={selected.role} onChange={e => updateField('role', e.target.value)}>
                        {!ROLES.includes(selected.role) && <option value={selected.role}>{getRoleLabel(selected.role)}</option>}
                        {ROLES.map(r => <option key={r} value={r}>{getRoleLabel(r)}</option>)}
                      </NativeSelect>
                    </div>
                    <div className="chapter-plan-field">
                      <Label htmlFor={fieldId('characters')}>{t('chapterCard.charactersLabel')}</Label>
                      <Input id={fieldId('characters')} value={selected.characters.join('、')}
                        onChange={e => updateField('characters', splitList(e.target.value))}
                        placeholder={t('chapterCard.charactersPlaceholder')} />
                    </div>
                  </div>
                </header>

                <div>
                  <section className="chapter-plan-section">
                    <header className="chapter-plan-section__head">
                      <h3>{t('chapterCard.storyProgression')}</h3>
                    </header>
                    <div className="chapter-plan-fields">
                      <div className="chapter-plan-field chapter-plan-field--full">
                        <Label htmlFor={fieldId('purpose')}>{t('chapterCard.purpose')}</Label>
                        <Textarea
                          id={fieldId('purpose')}
                          value={selected.purpose}
                          onChange={e => updateField('purpose', e.target.value)}
                          placeholder={t('chapterCard.purposePlaceholder')}
                          rows={2}
                        />
                      </div>
                      <div className="chapter-plan-field chapter-plan-field--full">
                        <Label htmlFor={fieldId('key-events')}>{t('chapterCard.keyEvents')}</Label>
                        <Textarea
                          id={fieldId('key-events')}
                          value={selected.keyEvents}
                          onChange={e => updateField('keyEvents', e.target.value)}
                          placeholder={t('chapterCard.keyEventsPlaceholder')}
                          rows={4}
                        />
                      </div>
                      <div className="chapter-plan-field chapter-plan-field--full">
                        <Label htmlFor={fieldId('suspense')}>{t('chapterCard.suspenseHook')}</Label>
                        <Textarea
                          id={fieldId('suspense')}
                          value={selected.suspenseHook}
                          onChange={e => updateField('suspenseHook', e.target.value)}
                          placeholder={t('chapterCard.suspenseHookPlaceholder')}
                          rows={2}
                        />
                      </div>
                    </div>
                  </section>
                  <section className="chapter-plan-section">
                    <header className="chapter-plan-section__head">
                      <div className="chapter-plan-section__title">
                        <h3>{t('chapterCard.scenesTitle')}</h3>
                        <span className="chapter-plan-section__hint">{t('chapterCard.scenesBudget', { budget, target })}</span>
                      </div>
                      <div className="chapter-plan-section__actions">
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={saving}
                          onClick={() => {
                            const id = crypto.randomUUID()
                            updateField('scenes', [...scenes, { id, title: t('chapterCard.sceneNewTitle'), words: 500, planOrigin: 'author' }])
                            setOpenSceneKeys(prev => ({ ...prev, [`${selected.chapterNumber}:${id}`]: true }))
                          }}
                        >
                          <Plus size={11} /> {t('chapterCard.sceneAdd')}
                        </Button>
                        <Button variant="outline" size="sm" disabled={saving} onClick={() => void handlePlanScenes()}>
                          <Sparkles size={11} /> {t('chapterCard.scenePlanGenerate')}
                        </Button>
                        {canPlanExperience && (experiencePending
                          ? <Button variant="ghost" size="sm" onClick={() => {
                            if (experienceRequest.current) experienceRequest.current.cancelled = true
                          }}>{t('chapterCard.experienceCancel')}</Button>
                          : <Button variant="outline" size="sm" disabled={saving} onClick={() => void requestExperienceProposal()}>
                            {t('chapterCard.experiencePlan')}
                          </Button>)}
                      </div>
                    </header>

                    {experiencePreview?.baseline === selected && <div className="chapter-plan-scene p-3 space-y-3">
                      <p className="text-sm">{t('chapterCard.experienceProposal', { count: experiencePreview.plan.presented.length })}</p>
                      {experiencePreview.plan.choices.map(choice => {
                        const index = Number(choice.sceneId.replace('scene-', '')) - 1
                        return <div key={choice.sceneId}>
                          <strong className="text-sm">{scenes[index]?.title || selected.title || t('chapterCard.sceneNewTitle')}</strong>
                          <ul className="list-disc ps-5 text-sm">
                            {choice.actions.map((action, i) => <li key={i}>{action}</li>)}
                          </ul>
                        </div>
                      })}
                      <div className="flex flex-wrap gap-2">
                        <Button size="sm" onClick={applyExperienceProposal}>{t('chapterCard.experienceApply')}</Button>
                        <Button variant="ghost" size="sm" onClick={() => setExperiencePreview(null)}>{t('chapterCard.experienceDismiss')}</Button>
                      </div>
                    </div>}

                    {scenes.length === 0 ? (
                      <p className="chapter-plan-section__empty">{t('chapterCard.scenePlanEmpty')}</p>
                    ) : (
                      <div className="chapter-plan-scene-list">
                        {scenes.map((scene, index) => {
                          const key = `${selected.chapterNumber}:${scene.id ?? index}`
                          const open = openSceneKeys[key] ?? (index === 0)
                          const sceneTitle = scene.title || t('chapterCard.sceneNewTitle')
                          const beatCount = scene.beats?.length ?? 0
                          return (
                            <article className={cn('chapter-plan-scene', open && 'is-open')} key={scene.id ?? index}>
                              <div className="chapter-plan-scene__head">
                                <button
                                  type="button"
                                  className="chapter-plan-scene__toggle"
                                  aria-expanded={open}
                                  onClick={() => setOpenSceneKeys(prev => ({ ...prev, [key]: !open }))}
                                >
                                  <ChevronDown size={14} className="chapter-plan-scene__chevron" />
                                  <span className="chapter-plan-scene__number">#{index + 1}</span>
                                  <span className="chapter-plan-scene__name">{sceneTitle}</span>
                                  <span className="chapter-plan-scene__meta">
                                    <span>{scene.words ?? 0} {t('words', { ns: 'common' })}</span>
                                    {beatCount > 0 && <span>{beatCount} {t('sceneBeats.title', { ns: 'panels' })}</span>}
                                  </span>
                                </button>
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  disabled={saving}
                                  onClick={() => updateField('scenes', scenes.filter((_, i) => i !== index))}
                                  aria-label={t('chapterCard.sceneRemove')}
                                  title={t('chapterCard.sceneRemove')}
                                >
                                  <Trash2 size={12} style={{ color: 'var(--color-text-muted)' }} />
                                </Button>
                              </div>

                              {open && (
                                <div className="chapter-plan-scene__body">
                                  <div className="chapter-plan-scene__title-row">
                                    <label className="chapter-plan-field">
                                      <span>{t('chapterCard.sceneTitle')}</span>
                                      <Input
                                        value={scene.title}
                                        onChange={e => updateScene(index, { title: e.target.value })}
                                        placeholder={t('chapterCard.sceneTitle')}
                                      />
                                    </label>
                                    <label className="chapter-plan-field chapter-plan-field--words">
                                      <span>{t('chapterCard.sceneWords')}</span>
                                      <Input
                                        type="number"
                                        value={scene.words ?? 0}
                                        onChange={e => updateScene(index, { words: parseInt(e.target.value) || 0 })}
                                      />
                                    </label>
                                  </div>

                                  <div className="chapter-plan-scene__grid">
                                    <label className="chapter-plan-field chapter-plan-field--full">
                                      <span>{t('chapterCard.sceneGoal')}</span>
                                      <Input
                                        value={scene.goal ?? ''}
                                        onChange={e => updateScene(index, { goal: e.target.value })}
                                        placeholder={t('chapterCard.sceneGoal')}
                                      />
                                    </label>
                                    <label className="chapter-plan-field">
                                      <span>{t('chapterCard.sceneConflict')}</span>
                                      <Input
                                        value={scene.conflict ?? ''}
                                        onChange={e => updateScene(index, { conflict: e.target.value })}
                                        placeholder={t('chapterCard.sceneConflict')}
                                      />
                                    </label>
                                    <label className="chapter-plan-field">
                                      <span>{t('chapterCard.sceneTurn')}</span>
                                      <Input
                                        value={scene.turn ?? ''}
                                        onChange={e => updateScene(index, { turn: e.target.value })}
                                        placeholder={t('chapterCard.sceneTurn')}
                                      />
                                    </label>
                                    <label className="chapter-plan-field">
                                      <span>{t('chapterCard.sceneProps')}</span>
                                      <Input
                                        value={(scene.props ?? []).join('、')}
                                        onChange={e => updateScene(index, { props: splitList(e.target.value) })}
                                        placeholder={t('chapterCard.sceneProps')}
                                      />
                                    </label>
                                    <label className="chapter-plan-field">
                                      <span>{t('chapterCard.sceneCharacters')}</span>
                                      <Input
                                        value={(scene.characters ?? []).join('、')}
                                        onChange={e => updateScene(index, { characters: splitList(e.target.value) })}
                                        placeholder={t('chapterCard.sceneCharacters')}
                                      />
                                    </label>
                                    <label className="chapter-plan-field">
                                      <Input
                                        value={scene.location ?? ''}
                                        onChange={e => updateScene(index, { location: e.target.value })}
                                        placeholder="地点（如 三号投候室）"
                                        aria-label="地点（如 三号投候室）"
                                      />
                                    </label>
                                    <label className="chapter-plan-field">
                                      <Input
                                        value={scene.bigSceneId ?? ''}
                                        onChange={e => updateScene(index, { bigSceneId: e.target.value })}
                                        placeholder="大场景编号（同一场景沿用）"
                                        aria-label="大场景编号（同一场景沿用）"
                                      />
                                    </label>
                                    <label className="chapter-plan-field">
                                      <Input
                                        value={scene.change ?? ''}
                                        onChange={e => updateScene(index, {
                                          change: (e.target.value === '' ? undefined : e.target.value) as 'none' | 'small' | 'big' | undefined,
                                        })}
                                        placeholder="切换：none / small / big"
                                        aria-label="切换：none / small / big"
                                      />
                                    </label>
                                    <label className="chapter-plan-field">
                                      <Input
                                        type="number"
                                        value={scene.envQuota ?? ''}
                                        onChange={e => updateScene(index, {
                                          envQuota: e.target.value === '' ? undefined : (parseInt(e.target.value) || 0),
                                        })}
                                        placeholder="环境配额（句）"
                                        aria-label="环境配额（句）"
                                      />
                                    </label>
                                  </div>

                                  <div className="chapter-plan-beats">
                                    <SceneBeatsEditor scene={scene} options={materialOptions} update={patch => updateScene(index, patch)} disabled={saving} />
                                  </div>
                                </div>
                              )}
                            </article>
                          )
                        })}
                      </div>
                    )}
                  </section>
                  <section className="chapter-plan-section">
                    <header className="chapter-plan-section__head">
                      <div className="chapter-plan-section__title">
                        <h3><label htmlFor={fieldId('guidance')}>{t('chapterCard.authorGuidance')}</label></h3>
                        <span className="chapter-plan-section__hint">{t('chapterCard.authorGuidanceHint')}</span>
                      </div>
                    </header>
                    <Textarea
                      id={fieldId('guidance')}
                      ref={guidanceRef}
                      value={selected.userGuidance}
                      onChange={e => updateField('userGuidance', e.target.value)}
                      placeholder={t('chapterCard.authorGuidancePlaceholder')}
                      rows={3}
                    />
                  </section>

                  <section className="chapter-plan-section">
                    <header className="chapter-plan-section__head">
                      <div className="chapter-plan-section__title">
                        <h3><label htmlFor={fieldId('notes')}>{t('chapterCard.chapterNotes')}</label></h3>
                        <span className="chapter-plan-section__hint">
                          {selected.notesUpdatedAt
                            ? t('chapterCard.chapterNotesGenerated', { date: new Date(selected.notesUpdatedAt).toLocaleDateString() })
                            : t('chapterCard.chapterNotesManual')
                          }
                        </span>
                      </div>
                    </header>
                    <Textarea
                      id={fieldId('notes')}
                      value={selected.notes || ''}
                      onChange={e => updateField('notes', e.target.value)}
                      placeholder={t('chapterCard.chapterNotesPlaceholder')}
                      rows={4}
                    />
                  </section>
                </div>
              </div>
            )
          })() : (
            <div className="chapter-plan-empty">
              <BookOpen size={36} />
              <span>{pinned ? t('references.empty.blueprint', { ns: 'panels' }) : t(blueprints.length ? 'chapterCard.selectChapter' : 'chapterCard.emptyStart')}</span>
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
