import { useState, useRef, useEffect } from 'react'
import { Save, Sparkles, Info, Loader2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useProjectStore } from '../../stores/project-store'
import { useLLMStore } from '../../stores/llm-store'
import { useWorkflowStore } from '../../stores/workflow-store'
import { ipc } from '../../services/ipc-client'
import type { NovelConfig } from '../../shared/ipc-channels'
import type { GeneratableField } from '../../services/workflows/commands/generate-field.command'
import { Button } from '../ui/Button'
import { Input } from '../ui/Input'
import { Textarea } from '../ui/Textarea'
import { NativeSelect } from '../ui/NativeSelect'
import GenerateConfigDialog from '../dialogs/GenerateConfigDialog'
import RuleItemsEditor from './RuleItemsEditor'
import AuthorCoreSettings from './AuthorCoreSettings'
import PromptSettings from '../settings/PromptSettings'
import PlatformPolicyPromotion from './PlatformPolicyPromotion'

/** Genre options with i18n labels (values kept in Chinese for backward compatibility) */
const GENRE_OPTIONS = [
  { value: '玄幻', labelKey: 'novelConfig.genres.xuanhuan' },
  { value: '仙侠', labelKey: 'novelConfig.genres.xianxia' },
  { value: '都市', labelKey: 'novelConfig.genres.urban' },
  { value: '科幻', labelKey: 'novelConfig.genres.scifi' },
  { value: '历史', labelKey: 'novelConfig.genres.history' },
  { value: '军事', labelKey: 'novelConfig.genres.military' },
  { value: '游戏', labelKey: 'novelConfig.genres.gaming' },
  { value: '末世', labelKey: 'novelConfig.genres.apocalypse' },
  { value: '悬疑', labelKey: 'novelConfig.genres.mystery' },
  { value: '灵异', labelKey: 'novelConfig.genres.paranormal' },
  { value: '言情', labelKey: 'novelConfig.genres.romance' },
  { value: '古言', labelKey: 'novelConfig.genres.historicalRomance' },
  { value: '现言', labelKey: 'novelConfig.genres.modernRomance' },
  { value: '奇幻', labelKey: 'novelConfig.genres.fantasy' },
  { value: '武侠', labelKey: 'novelConfig.genres.wuxia' },
  { value: '轻小说', labelKey: 'novelConfig.genres.lightNovel' },
  { value: '同人', labelKey: 'novelConfig.genres.fanfic' },
  { value: '职场', labelKey: 'novelConfig.genres.workplace' },
] as const

/** 风格档案（style_profiles）在渲染层的只读视图 */
interface StyleProfileView {
  id: number
  name: string
  isActive: boolean
  rules: string[]
  promptHint: string
}

/** 小说配置编辑器 — Tab 内的可视化配置面板 */
export default function NovelConfigEditor() {
  const { t } = useTranslation('editors')
  // ✅ 用 selector 精确订阅：只有 currentProject 变化时才重新渲染
  //    不订阅 fileTree、recentProjects 等无关字段
  const currentProject = useProjectStore(s => s.currentProject)
  const updateNovelConfig = useProjectStore(s => s.updateNovelConfig)
  const saveProject = useProjectStore(s => s.saveProject)
  const defaultModelId = useLLMStore(s => s.defaultModelId)
  // ✅ addLog 用 getState() 命令式调用，不订阅 workflow store
  //    避免 AI 流式生成时 globalLogs 高频更新导致本组件被动重渲染
  const addLog = useWorkflowStore.getState().addLog
  const [saving, setSaving] = useState(false)
  const [showGenerateConfig, setShowGenerateConfig] = useState(false)
  /** 规则区视图：结构化条目 / 原文 */
  const [ruleView, setRuleView] = useState<'items' | 'raw'>('items')

  // 各区块的独立生成状态
  const [generatingField, setGeneratingField] = useState<GeneratableField | null>(null)

  // 文风指纹：粘贴样章 + 学习状态
  const [styleSample, setStyleSample] = useState('')
  const [learningStyle, setLearningStyle] = useState(false)

  // P4-2 风格档案：列表 + 编辑表单
  const [styleProfiles, setStyleProfiles] = useState<StyleProfileView[]>([])
  const [editingProfileId, setEditingProfileId] = useState<number | 'new' | null>(null)
  const [profileName, setProfileName] = useState('')
  const [profileHint, setProfileHint] = useState('')
  const [profileRules, setProfileRules] = useState('')

  const loadStyleProfiles = async () => {
    try {
      const list = await ipc.invoke('db:style-list') as StyleProfileView[]
      setStyleProfiles(Array.isArray(list) ? list : [])
    } catch {
      setStyleProfiles([])
    }
  }

  useEffect(() => {
    void loadStyleProfiles()
  }, [currentProject?.path])

  const openProfileEditor = (profile?: StyleProfileView, useFingerprint = false) => {
    setEditingProfileId(profile?.id ?? 'new')
    setProfileName(profile?.name ?? t('novelConfig.styleProfiles.create'))
    setProfileHint(profile?.promptHint ?? (useFingerprint ? (config?.styleReference || '') : ''))
    setProfileRules((profile?.rules ?? []).join('\n'))
  }

  const handleSaveProfile = async () => {
    const name = profileName.trim()
    if (!name) {
      addLog('error', `⚠️ ${t('novelConfig.styleProfiles.needName')}`)
      return
    }
    const payload = {
      name,
      promptHint: profileHint,
      rules: profileRules.split('\n').map((r) => r.trim()).filter(Boolean),
      isActive: editingProfileId === 'new'
        ? styleProfiles.every((p) => !p.isActive)
        : (styleProfiles.find((p) => p.id === editingProfileId)?.isActive ?? false),
    }
    try {
      if (editingProfileId === 'new') {
        await ipc.invoke('db:style-create', payload)
      } else if (typeof editingProfileId === 'number') {
        await ipc.invoke('db:style-update', editingProfileId, payload)
      }
      addLog('info', `✅ ${t('novelConfig.styleProfiles.saved')}`)
      setEditingProfileId(null)
      await loadStyleProfiles()
    } catch (e) {
      addLog('error', t('novelConfig.styleProfiles.failed', { error: String(e) }))
    }
  }

  const handleActivateProfile = async (id: number) => {
    try {
      await ipc.invoke('db:style-set-active', id)
      addLog('info', `✅ ${t('novelConfig.styleProfiles.activated')}`)
      await loadStyleProfiles()
    } catch (e) {
      addLog('error', t('novelConfig.styleProfiles.failed', { error: String(e) }))
    }
  }

  const handleDeleteProfile = async (id: number) => {
    if (!window.confirm(t('novelConfig.styleProfiles.confirmDelete'))) return
    try {
      await ipc.invoke('db:style-delete', id)
      addLog('info', `✅ ${t('novelConfig.styleProfiles.deleted')}`)
      if (editingProfileId === id) setEditingProfileId(null)
      await loadStyleProfiles()
    } catch (e) {
      addLog('error', t('novelConfig.styleProfiles.failed', { error: String(e) }))
    }
  }

  // 直接从 Store 读取配置 — 单一数据源，无需 local state 镜像
  const config = currentProject?.novelConfig ?? null

  if (!config || !currentProject) return (
    <div className="h-full flex items-center justify-center" style={{ color: 'var(--color-text-muted)' }}>
      <span className="text-sm opacity-50">{t('novelConfig.loadingConfig')}</span>
    </div>
  )

  // 直接写 Store — 消除双向同步风险
  const update = <K extends keyof NovelConfig>(key: K, value: NovelConfig[K]) => {
    updateNovelConfig({ [key]: value })
  }

  /** 保存配置 — Store 已是最新数据，仅需持久化到磁盘 */
  const handleSave = async () => {
    if (!config || saving) return
    setSaving(true)
    try {
      if (!await saveProject()) throw new Error(t('novelConfig.messages.saveFailed'))
      addLog('info', `📝 ${t('novelConfig.messages.configSaved')}`)
    } catch (error) {
      console.error('[NovelConfigEditor] Save failed:', error)
      addLog('error', `${t('novelConfig.messages.saveFailed')}: ${error}`)
    } finally {
      setSaving(false)
    }
  }

  /** AI 生成配置 — 打开弹框 */
  const handleAIGenerate = () => {
    if (!defaultModelId) {
      addLog('error', `⚠️ ${t('novelConfig.messages.noAIModel')}`)
      return
    }
    setShowGenerateConfig(true)
  }

  /** 单字段 AI 生成 */
  const handleFieldGenerate = async (fieldKey: GeneratableField) => {
    if (!defaultModelId) {
      addLog('error', `⚠️ ${t('novelConfig.messages.noAIModel')}`)
      return
    }
    if (generatingField) return // 防止并发

    setGeneratingField(fieldKey)
    try {
      const { GenerateFieldCommand } = await import('../../services/workflows/commands/generate-field.command')
      const cmd = new GenerateFieldCommand(fieldKey)
      await cmd.execute({
        step: { id: '', commandId: '', name: '', params: {} },
        context: { data: {}, cancelled: false },
        callbacks: {
          log: (msg: string) => useWorkflowStore.getState().addLog('info', msg),
          setProgress: () => { },
          appendText: () => { },
        },
      })
    } catch (e) {
      addLog('error', `${t('novelConfig.messages.generateFailed')}: ${e}`)
    } finally {
      setGeneratingField(null)
    }
  }

  /** 学习文风指纹：fromSample=true 用粘贴的样章，false 用本项目已写章节 */
  const handleLearnStyle = async (fromSample: boolean) => {
    if (!defaultModelId) {
      addLog('error', '⚠️ 请先在设置中配置 AI 模型')
      return
    }
    if (learningStyle) return
    if (fromSample && !styleSample.trim()) {
      addLog('error', '⚠️ 请先在下方粘贴一段你的样章文本')
      return
    }

    setLearningStyle(true)
    try {
      const { AnalyzeWritingStyleCommand } = await import('../../services/workflows/commands/analyze-style.command')
      const cmd = new AnalyzeWritingStyleCommand(fromSample ? styleSample : undefined)
      const result = await cmd.execute({
        step: { id: '', commandId: '', name: '', params: {} },
        context: { data: {}, cancelled: false },
        callbacks: {
          log: (msg: string) => useWorkflowStore.getState().addLog('info', msg),
          setProgress: () => { },
          appendText: () => { },
        },
      })
      if (result && fromSample) setStyleSample('')
    } catch (e) {
      addLog('error', `文风学习失败：${e}`)
    } finally {
      setLearningStyle(false)
    }
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="max-w-3xl mx-auto px-8 py-6">
        {/* 头部 */}
        <div className="flex items-center justify-between mb-6">
          <div>
            <h2 className="text-lg font-bold" style={{ color: 'var(--color-text)' }}>
              {t('novelConfig.title')}
            </h2>
            <p className="text-xs mt-1" style={{ color: 'var(--color-text-muted)' }}>
              {t('novelConfig.description')}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="ai" onClick={handleAIGenerate}>
              <Sparkles size={13} /> {t('novelConfig.aiFillConfig')}
            </Button>
            <Button variant="outline" onClick={handleSave} disabled={saving}>
              <Save size={13} /> {saving ? t('novelConfig.saving') : t('novelConfig.save')}
            </Button>
          </div>
        </div>

        {/* 配置表单 */}
        <div className="space-y-5">
          <AuthorCoreSettings key={currentProject?.path} value={config.authorCore} onChange={value => update('authorCore', value)} />
          {/* 基本信息 */}
          <Section title={t('novelConfig.basicInfo')} t={t}>
            <div className="grid grid-cols-3 gap-4">
              <Field label={t('novelConfig.genre')}>
                <NativeSelect value={config.genre} onChange={(e) => update('genre', e.target.value)}>
                  {GENRE_OPTIONS.map((g) => (
                    <option key={g.value} value={g.value}>{t(g.labelKey)}</option>
                  ))}
                </NativeSelect>
              </Field>
              <Field label={t('novelConfig.subGenre')}>
                <Input value={config.subGenre} onChange={(e) => update('subGenre', e.target.value)} placeholder={t('novelConfig.subGenrePlaceholder')} />
              </Field>
              <Field label={t('novelConfig.targetAudience')}>
                <NativeSelect value={config.targetAudience} onChange={(e) => update('targetAudience', e.target.value)}>
                  <option value="男频">{t('novelConfig.male')}</option>
                  <option value="女频">{t('novelConfig.female')}</option>
                  <option value="双性向">{t('novelConfig.both')}</option>
                  <option value="全龄">{t('novelConfig.allAges')}</option>
                </NativeSelect>
              </Field>
            </div>
            <div className="grid grid-cols-4 gap-4 mt-4">
              <Field label={t('novelConfig.plotStructure')} tipItems={[
                t('novelConfig.plotStructureTips.three_act'),
                t('novelConfig.plotStructureTips.heros_journey'),
                t('novelConfig.plotStructureTips.save_the_cat'),
                t('novelConfig.plotStructureTips.kishotenketsu'),
                t('novelConfig.plotStructureTips.multi_thread'),
                t('novelConfig.plotStructureTips.freeform'),
              ]}>
                <NativeSelect value={config.plotStructure || 'three_act'} onChange={(e) => update('plotStructure', e.target.value as NovelConfig['plotStructure'])}>
                  <option value="three_act">{t('novelConfig.plotStructureOptions.three_act')}</option>
                  <option value="heros_journey">{t('novelConfig.plotStructureOptions.heros_journey')}</option>
                  <option value="save_the_cat">{t('novelConfig.plotStructureOptions.save_the_cat')}</option>
                  <option value="kishotenketsu">{t('novelConfig.plotStructureOptions.kishotenketsu')}</option>
                  <option value="multi_thread">{t('novelConfig.plotStructureOptions.multi_thread')}</option>
                  <option value="freeform">{t('novelConfig.plotStructureOptions.freeform')}</option>
                </NativeSelect>
              </Field>
              <Field label={t('novelConfig.narrativePOV')} tipItems={[
                t('novelConfig.narrativePOVTips.first_person'),
                t('novelConfig.narrativePOVTips.third_limited'),
                t('novelConfig.narrativePOVTips.third_omniscient'),
                t('novelConfig.narrativePOVTips.multi_pov'),
              ]}>
                <NativeSelect value={config.narrativePOV || 'third_limited'} onChange={(e) => update('narrativePOV', e.target.value as NovelConfig['narrativePOV'])}>
                  <option value="first_person">{t('novelConfig.narrativePOVOptions.first_person')}</option>
                  <option value="third_limited">{t('novelConfig.narrativePOVOptions.third_limited')}</option>
                  <option value="third_omniscient">{t('novelConfig.narrativePOVOptions.third_omniscient')}</option>
                  <option value="multi_pov">{t('novelConfig.narrativePOVOptions.multi_pov')}</option>
                </NativeSelect>
              </Field>
              <Field label={t('novelConfig.totalChapters')}>
                <Input
                  type="number"
                  value={config.totalChapters}
                  onChange={(e) => update('totalChapters', (e.target.value === '' ? '' : parseInt(e.target.value)) as number)}
                  onBlur={() => {
                    const v = Number(config.totalChapters)
                    if (!v || v < 1) update('totalChapters', 100)
                  }}
                  placeholder="100"
                  min={1}
                />
              </Field>
              <Field label={t('novelConfig.wordsPerChapter')}>
                <Input
                  type="number"
                  value={config.wordsPerChapter}
                  onChange={(e) => update('wordsPerChapter', (e.target.value === '' ? '' : parseInt(e.target.value)) as number)}
                  onBlur={() => {
                    const v = Number(config.wordsPerChapter)
                    if (!v || v < 100) update('wordsPerChapter', 3000)
                  }}
                  placeholder="3000"
                  min={100}
                />
              </Field>
            </div>
          </Section>

          {/* 核心大纲 */}
          <Section
            title={t('novelConfig.coreOutline')}
            desc={t('novelConfig.coreOutlineDesc')}
            aiFieldKey="coreOutline"
            generatingField={generatingField}
            onAIGenerate={handleFieldGenerate}
            t={t}
          >
            <Textarea value={config.coreOutline} onChange={(e) => update('coreOutline', e.target.value)} placeholder={t('novelConfig.coreOutlinePlaceholder')} rows={4} />
          </Section>

          {/* 世界观设定 */}
          <Section
            title={t('novelConfig.worldSetting')}
            desc={t('novelConfig.worldSettingDesc')}
            aiFieldKey="worldSetting"
            generatingField={generatingField}
            onAIGenerate={handleFieldGenerate}
            t={t}
          >
            <Textarea value={config.worldSetting} onChange={(e) => update('worldSetting', e.target.value)} placeholder={t('novelConfig.worldSettingPlaceholder')} rows={4} />
          </Section>

          {/* 规则区 */}
          <Section
            title={t('novelConfig.rulebook')}
            desc={t('novelConfig.rulebookDesc')}
            t={t}
          >
            <div className="flex items-center gap-2 mb-2">
              <Button
                variant={ruleView === 'items' ? 'default' : 'outline'}
                size="sm"
                onClick={() => setRuleView('items')}
              >
                结构化条目
              </Button>
              <Button
                variant={ruleView === 'raw' ? 'default' : 'outline'}
                size="sm"
                onClick={() => setRuleView('raw')}
              >
                原文视图
              </Button>
            </div>
            {ruleView === 'items' ? (
              <RuleItemsEditor
                rulebook={config.rulebook || ''}
                onCompiled={compiled => update('rulebook', compiled)}
              />
            ) : (
              <div className="space-y-1.5">
                <Textarea
                  value={config.rulebook || ''}
                  onChange={(e) => update('rulebook', e.target.value)}
                  placeholder={t('novelConfig.rulebookPlaceholder')}
                  rows={10}
                />
                <p className="text-[0.7rem] text-amber-500">
                  直接编辑原文不会同步结构化条目库，生成/审稿注入仍以条目库为准。建议回到「结构化条目」修改。
                </p>
              </div>
            )}
          </Section>

          {/* 金手指 */}
          <Section
            title={t('novelConfig.goldenFinger')}
            desc={t('novelConfig.goldenFingerDesc')}
            aiFieldKey="goldenFinger"
            generatingField={generatingField}
            onAIGenerate={handleFieldGenerate}
            t={t}
          >
            <Textarea value={config.goldenFinger} onChange={(e) => update('goldenFinger', e.target.value)} placeholder={t('novelConfig.goldenFingerPlaceholder')} rows={3} />
          </Section>

          {/* 主角人设 */}
          <Section
            title={t('novelConfig.protagonistProfile')}
            desc={t('novelConfig.protagonistProfileDesc')}
            aiFieldKey="protagonistProfile"
            generatingField={generatingField}
            onAIGenerate={handleFieldGenerate}
            t={t}
          >
            <Textarea value={config.protagonistProfile} onChange={(e) => update('protagonistProfile', e.target.value)} placeholder={t('novelConfig.protagonistProfilePlaceholder')} rows={4} />
          </Section>

          {/* 全局写作要求 */}
          <Section
            title={t('novelConfig.globalGuidance')}
            desc={t('novelConfig.globalGuidanceDesc')}
            aiFieldKey="globalGuidance"
            generatingField={generatingField}
            onAIGenerate={handleFieldGenerate}
            t={t}
          >
            <Textarea
              value={config.globalGuidance}
              onChange={(e) => update('globalGuidance', e.target.value)}
              placeholder={t('novelConfig.globalGuidancePlaceholder')}
              rows={6}
            />
          </Section>

          <Section title={t('novelConfig.reviewGuidance')} desc={t('novelConfig.reviewGuidanceDesc')} t={t}>
            <Textarea
              aria-label={t('novelConfig.reviewGuidance')}
              value={config.reviewGuidance ?? ''}
              onChange={(e) => update('reviewGuidance', e.target.value)}
              placeholder={t('novelConfig.reviewGuidancePlaceholder')}
              rows={4}
            />
            <PlatformPolicyPromotion key={`${currentProject.path}:review`} projectPath={currentProject.path} kind="review" text={config.reviewGuidance ?? ''} />
          </Section>

          {/* 文风配置 */}
          <Section
            title={t('novelConfig.writingStyle')}
            desc={t('novelConfig.writingStyleDesc')}
            aiFieldKey="writingStyle"
            generatingField={generatingField}
            onAIGenerate={handleFieldGenerate}
            t={t}
          >
            <label className="mb-2 flex flex-wrap items-center gap-2 text-xs text-[var(--color-text-muted)]">
              {t('novelConfig.techniqueLabel')}
              <NativeSelect
                className="max-w-60"
                value=""
                onChange={event => {
                  const technique = t(`novelConfig.${event.target.value}Prompt`)
                  const lines = (config.writingStyle ?? '').split('\n')
                  if (!lines.some(line => line.trim() === technique)) {
                    update('writingStyle', [config.writingStyle?.trimEnd(), technique].filter(Boolean).join('\n'))
                  }
                }}
              >
                <option value="" disabled>{t('novelConfig.techniquePlaceholder')}</option>
                {['perspective', 'deduction', 'dialogue'].map(key =>
                  <option key={key} value={key}>{t(`novelConfig.${key}Technique`)}</option>
                )}
              </NativeSelect>
            </label>
            <Textarea
              value={config.writingStyle || ''}
              onChange={(e) => update('writingStyle', e.target.value)}
              placeholder={t('novelConfig.writingStylePlaceholder')}
              rows={6}
            />
            <PlatformPolicyPromotion key={`${currentProject.path}:prose`} projectPath={currentProject.path} kind="prose" text={config.writingStyle ?? ''} />
          </Section>

          {/* 文风指纹 */}
          <Section
            title="文风指纹（学习你的文笔）"
            desc="粘贴一段你自己写的、最能代表你文风的正文，AI 会提炼成「文风指纹」，写稿时自动注入让 AI 更贴近你本人。与上方「文风配置」（写作意图）互不覆盖。"
            t={t}
          >
            <Textarea
              value={config.styleReference || ''}
              onChange={(e) => update('styleReference', e.target.value)}
              placeholder="暂无文风指纹。可在下方粘贴样章后点「从样章学习」，或直接手动填写…"
              rows={5}
            />
            <div className="mt-3">
              <label className="text-xs mb-1 block font-medium text-[var(--color-text-muted)]">
                粘贴你的样章文本（约 1000–5000 字最有代表性）
              </label>
              <Textarea
                value={styleSample}
                onChange={(e) => setStyleSample(e.target.value)}
                placeholder="把你满意的、最能体现你文风的一段正文粘贴到这里，然后点「从样章学习」…"
                rows={5}
              />
            </div>
            <div className="flex items-center gap-2 mt-3">
              <Button variant="ai" size="sm" onClick={() => handleLearnStyle(true)} disabled={learningStyle}>
                {learningStyle ? <Loader2 size={11} className="animate-spin" /> : <Sparkles size={11} />}
                {learningStyle ? '学习中...' : '从样章学习'}
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => handleLearnStyle(false)}
                disabled={learningStyle}
                title="不使用上方粘贴文本，改为分析本项目已写好的最近 5 章正文"
              >
                从已写章节学习
              </Button>
            </div>
          </Section>

          {/* 风格档案（P4-2） */}
          <Section
            title={t('novelConfig.styleProfiles.title')}
            desc={t('novelConfig.styleProfiles.desc')}
            t={t}
          >
            {styleProfiles.length === 0 && (
              <p className="text-xs" style={{ color: 'var(--color-text-muted)' }}>
                {t('novelConfig.styleProfiles.empty')}
              </p>
            )}
            <div className="space-y-2">
              {styleProfiles.map((p) => (
                <div
                  key={p.id}
                  className="flex items-center justify-between gap-2 rounded-[var(--radius-md)] border px-3 py-2"
                  style={{ borderColor: 'var(--color-border)' }}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium truncate" style={{ color: 'var(--color-text)' }}>
                        {p.name}
                      </span>
                      {p.isActive && (
                        <span
                          className="text-[10px] px-1.5 py-0.5 rounded"
                          style={{ background: 'var(--color-accent)', color: '#fff' }}
                        >
                          {t('novelConfig.styleProfiles.active')}
                        </span>
                      )}
                    </div>
                    <div className="text-xs mt-0.5 truncate" style={{ color: 'var(--color-text-muted)' }}>
                      {p.promptHint || (p.rules.length ? `${p.rules.length} × rules` : '—')}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <Button variant="ghost" size="sm" onClick={() => openProfileEditor(p)}>
                      {t('novelConfig.styleProfiles.edit')}
                    </Button>
                    {!p.isActive && (
                      <Button variant="outline" size="sm" onClick={() => handleActivateProfile(p.id)}>
                        {t('novelConfig.styleProfiles.activate')}
                      </Button>
                    )}
                    <Button variant="ghost" size="sm" onClick={() => handleDeleteProfile(p.id)}>
                      {t('novelConfig.styleProfiles.delete')}
                    </Button>
                  </div>
                </div>
              ))}
            </div>

            {editingProfileId !== null ? (
              <div className="mt-3 space-y-2">
                <Field label={t('novelConfig.styleProfiles.nameLabel')}>
                  <Input
                    value={profileName}
                    onChange={(e) => setProfileName(e.target.value)}
                    placeholder={t('novelConfig.styleProfiles.namePlaceholder')}
                  />
                </Field>
                <Field label={t('novelConfig.styleProfiles.hintLabel')}>
                  <Textarea
                    value={profileHint}
                    onChange={(e) => setProfileHint(e.target.value)}
                    placeholder={t('novelConfig.styleProfiles.hintPlaceholder')}
                    rows={4}
                  />
                </Field>
                <Field label={t('novelConfig.styleProfiles.rulesLabel')}>
                  <Textarea
                    value={profileRules}
                    onChange={(e) => setProfileRules(e.target.value)}
                    placeholder={t('novelConfig.styleProfiles.rulesPlaceholder')}
                    rows={3}
                  />
                </Field>
                <div className="flex items-center gap-2">
                  <Button variant="default" size="sm" onClick={handleSaveProfile}>
                    <Save size={11} /> {t('novelConfig.styleProfiles.save')}
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setEditingProfileId(null)}>
                    {t('novelConfig.styleProfiles.cancel')}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-2 mt-3">
                <Button variant="outline" size="sm" onClick={() => openProfileEditor()}>
                  {t('novelConfig.styleProfiles.create')}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => openProfileEditor(undefined, true)}
                  disabled={!config.styleReference?.trim()}
                >
                  {t('novelConfig.styleProfiles.createFromFingerprint')}
                </Button>
              </div>
            )}
          </Section>

          {/* 项目词表（接地气） */}
          <Section
            title={t('novelConfig.wordList.title')}
            desc={t('novelConfig.wordList.desc')}
            t={t}
          >
            <label className="text-xs mb-1 block font-medium text-[var(--color-text-muted)]">
              {t('novelConfig.wordList.bannedLabel')}
            </label>
            <Textarea
              value={(config.bannedTerms ?? []).join('\n')}
              onChange={(e) => update('bannedTerms', e.target.value.split('\n'))}
              placeholder={t('novelConfig.wordList.bannedPlaceholder')}
              rows={4}
            />
            <label className="text-xs mb-1 mt-3 block font-medium text-[var(--color-text-muted)]">
              {t('novelConfig.wordList.replaceLabel')}
            </label>
            <Textarea
              value={Object.entries(config.replacements ?? {}).map(([k, v]) => `${k}=>${v}`).join('\n')}
              onChange={(e) => {
                const map: Record<string, string> = {}
                for (const line of e.target.value.split('\n')) {
                  const [from, ...rest] = line.split('=>')
                  const key = from.trim()
                  if (key) map[key] = rest.join('=>').trim()
                }
                update('replacements', map)
              }}
              placeholder={t('novelConfig.wordList.replacePlaceholder')}
              rows={4}
            />
          </Section>

          {/* 美术风格（文生图） */}
          <Section
            title="美术风格（配图统一画风）"
            desc="统一注入到「角色人设图」与「章节配图」的提示词末尾，保证全书插图画风一致。留空则不干预。"
            t={t}
          >
            <Textarea
              value={config.artStyle || ''}
              onChange={(e) => update('artStyle', e.target.value)}
              placeholder="如：卡通动画风格，扁平明亮的色块，柔和光照，儿童动画质感，无文字水印…"
              rows={3}
            />
            <div className="mt-3">
              <label className="text-xs mb-1 block font-medium text-[var(--color-text-muted)]">
                反向提示词（描述不希望出现的元素，比写在上方的「禁止…」更有效）
              </label>
              <Textarea
                value={config.negativePrompt || ''}
                onChange={(e) => update('negativePrompt', e.target.value)}
                placeholder="如：写实风格，3D渲染，真人，人形，直立双足，文字，水印，多余肢体，画面模糊…"
                rows={3}
              />
            </div>
          </Section>

          {/* 参考作品 */}
          <Section title={t('novelConfig.referenceWorks')} desc={t('novelConfig.referenceWorksDesc')} t={t}>
            <Textarea value={config.referenceWorks || ''} onChange={(e) => update('referenceWorks', e.target.value)} placeholder={t('novelConfig.referenceWorksPlaceholder')} rows={2} />
          </Section>
          <details className="rounded-xl border border-[var(--color-border)] p-4">
            <summary className="cursor-pointer text-sm font-medium">{t('general.prompts', { ns: 'settings' })}</summary>
            <div className="mt-4"><PromptSettings scope="project" /></div>
          </details>
        </div>
      </div>

      {/* AI 生成配置弹框 */}
      <GenerateConfigDialog
        isOpen={showGenerateConfig}
        onClose={() => setShowGenerateConfig(false)}
        onGenerated={(parsed) => {
          // 直接写 Store，组件自动重新渲染
          updateNovelConfig(parsed)
        }}
      />
    </div>
  )
}

/** 表单分组 — 支持右上角 AI 生成按钮 */
function Section({
  title,
  desc,
  children,
  aiFieldKey,
  generatingField,
  onAIGenerate,
  t,
}: {
  title: string
  desc?: string
  children: React.ReactNode
  /** 对应 NovelConfig 中的字段 key，传入则显示 AI 生成按钮 */
  aiFieldKey?: GeneratableField
  /** 当前正在生成的字段（全局共享状态，防止并发） */
  generatingField?: GeneratableField | null
  /** AI 生成回调 */
  onAIGenerate?: (fieldKey: GeneratableField) => void
  /** i18n translation function */
  t: (key: string, options?: Record<string, unknown>) => string
}) {
  const isGenerating = aiFieldKey != null && generatingField === aiFieldKey
  const isAnyGenerating = generatingField != null
  const showAIButton = aiFieldKey != null && onAIGenerate != null

  return (
    <div className="p-4 rounded-xl bg-[var(--color-sidebar)] border border-[var(--color-border)]">
      <div className="flex items-start justify-between mb-3">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold text-[var(--color-text)]">{title}</h3>
          {desc && <p className="text-xs mt-0.5" style={{ color: 'var(--color-text-muted)' }}>{desc}</p>}
        </div>
        {showAIButton && (
          <Button
            variant="ai"
            size="sm"
            onClick={() => onAIGenerate(aiFieldKey)}
            disabled={isAnyGenerating}
            className="flex-shrink-0 ml-3"
            title={isGenerating ? t('novelConfig.section.generating') : t('novelConfig.section.aiGenerateFor', { title })}
          >
            {isGenerating
              ? <Loader2 size={11} className="animate-spin" />
              : <Sparkles size={11} />
            }
            {isGenerating ? t('novelConfig.section.generatingShort') : t('novelConfig.section.aiGenerate')}
          </Button>
        )}
      </div>
      {children}
    </div>
  )
}

/** 表单字段 */
function Field({ label, tipItems, children }: { label: string; tipItems?: string[]; children: React.ReactNode }) {
  const [showTip, setShowTip] = useState(false)
  const tipRef = useRef<HTMLDivElement>(null)

  return (
    <div>
      <label className="text-xs mb-1 flex items-center gap-1 font-medium text-[var(--color-text-muted)]">
        {label}
        {tipItems && tipItems.length > 0 && (
          <span
            style={{ position: 'relative', display: 'inline-flex' }}
            onMouseEnter={() => setShowTip(true)}
            onMouseLeave={() => setShowTip(false)}
          >
            <Info size={11} style={{ opacity: 0.5 }} />
            {showTip && (
              <div
                ref={tipRef}
                style={{
                  position: 'absolute',
                  bottom: '100%',
                  left: '50%',
                  transform: 'translateX(-50%)',
                  marginBottom: 6,
                  padding: '8px 12px',
                  borderRadius: 8,
                  fontSize: 11,
                  lineHeight: 1.6,
                  whiteSpace: 'pre-line',
                  color: 'var(--color-text)',
                  background: 'var(--color-bg-elevated, var(--color-sidebar))',
                  border: '1px solid var(--color-border)',
                  boxShadow: '0 4px 16px rgba(0,0,0,0.25)',
                  zIndex: 9999,
                  width: 260,
                  pointerEvents: 'none',
                }}
              >
                {tipItems.map((item, i) => {
                  // Handle both Chinese "：" and English ":" separators
                  const separator = item.includes('：') ? '：' : ': '
                  const parts = item.split(separator)
                  const title = parts[0]
                  const rest = parts.slice(1).join(separator)
                  return (
                    <div key={i} style={{ paddingLeft: 0 }}>
                      <span style={{ color: 'var(--color-accent)', fontWeight: 600 }}>{title}</span>
                      {separator + rest}
                    </div>
                  )
                })}
              </div>
            )}
          </span>
        )}
      </label>
      {children}
    </div>
  )
}
