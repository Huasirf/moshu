import { useState, useRef, useCallback } from 'react'
import { ChevronDown, ChevronRight, Globe, FolderOpen, RotateCcw, AlertTriangle } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import i18n from '../../i18n'
import {
  BUILTIN_PROMPTS,
  EDITABLE_PROMPT_KEYS,
  getPromptTemplate,
  getPromptSource,
  getPromptName,
  getPromptDescription,
  getLocalizedContent,
  getLocalizedSystemRole,
  getLegacyGlobalPrompt,
  renderPrompt,
  saveCustomPrompt,
  saveProjectCustomPrompt,
  deleteCustomPrompt,
  deleteProjectCustomPrompt,
  type PromptTemplate,
} from '../../services/prompt-templates'
import { useProjectStore } from '../../stores/project-store'
import { Button } from '../ui/Button'
import { confirm } from '../ui/Confirm'
import { cn } from '../../lib/utils'
import PlatformPolicySettings from './PlatformPolicySettings'

/** Получить переведённое описание переменной */
function getVariableDesc(varName: string, fallback: string): string {
  const key = `promptVariables.${varName}`
  const translated = i18n.t(key, { ns: 'settings' })
  return translated !== key ? translated : fallback
}

// ==================== 来源标签配置 ====================

const SOURCE_CONFIG = {
  builtin: { labelKey: 'prompts.builtin', color: 'var(--color-text-muted)', bg: 'var(--color-hover)' },
  global: { labelKey: 'prompts.global', color: '#3b82f6', bg: 'rgba(59, 130, 246, 0.1)' },
  project: { labelKey: 'prompts.project', color: '#f59e0b', bg: 'rgba(245, 158, 11, 0.1)' },
} as const

type PromptSettingsScope = 'platform' | 'project' | 'both'

function withEditedContent(template: PromptTemplate, content: string): PromptTemplate {
  return {
    ...template,
    content: i18n.language.startsWith('zh') ? content : template.content,
    contentLocalized: { ...template.contentLocalized, [i18n.language]: content },
  }
}

function withoutOutputFormat(template: PromptTemplate): PromptTemplate {
  const editable = { ...template }
  delete editable.systemSuffix
  delete editable.systemSuffixLocalized
  return editable
}

/** 提示词模板设置面板 */
export default function PromptSettings({ scope = 'both' }: { scope?: PromptSettingsScope } = {}) {
  const { t, i18n: locale } = useTranslation('settings')
  const projectPath = useProjectStore((s) => scope === 'platform' || s.loading ? null : s.currentProject?.path ?? null)
  const [expandedKey, setExpandedKey] = useState<string | null>(null)
  // 强制刷新用（保存/恢复后 getPromptSource 的结果会变）
  const [, setRefreshKey] = useState(0)

  // 获取可编辑的模板列表
  const editableTemplates = BUILTIN_PROMPTS.filter((t) => EDITABLE_PROMPT_KEYS.includes(t.key))

  const handleToggle = (key: string) => {
    setExpandedKey((prev) => (prev === key ? null : key))
  }

  const triggerRefresh = useCallback(() => setRefreshKey((k) => k + 1), [])

  if (scope === 'project' && !projectPath) return <p className="text-sm">{t('prompts.noProject')}</p>

  return (
    <div className="space-y-2">
      {scope !== 'project' && <PlatformPolicySettings />}
      <p className="rounded-lg bg-[var(--color-hover)] px-3 py-2.5 text-xs text-[var(--color-text-muted)]">
        {t(`prompts.scope.${scope}`)}
      </p>

      {editableTemplates.map((builtinTemplate) => {
        const source = scope === 'platform' ? getPromptSource(builtinTemplate.key, 'platform') : getPromptSource(builtinTemplate.key)
        const currentTemplate = (scope === 'platform'
          ? getPromptTemplate(builtinTemplate.key, 'platform')
          : getPromptTemplate(builtinTemplate.key)) ?? builtinTemplate
        const isExpanded = expandedKey === builtinTemplate.key

        return (
          <TemplateItem
            key={`${scope}:${projectPath ?? ''}:${locale.language}:${builtinTemplate.key}`}
            builtinTemplate={builtinTemplate}
            currentTemplate={currentTemplate}
            source={source}
            isExpanded={isExpanded}
            onToggle={() => handleToggle(builtinTemplate.key)}
            projectPath={projectPath}
            scope={scope}
            onSaved={triggerRefresh}
          />
        )
      })}
    </div>
  )
}

// ==================== 单个模板条目 ====================

function TemplateItem({
  builtinTemplate,
  currentTemplate,
  source,
  isExpanded,
  onToggle,
  projectPath,
  scope,
  onSaved,
}: {
  builtinTemplate: PromptTemplate
  currentTemplate: PromptTemplate
  source: 'builtin' | 'global' | 'project'
  isExpanded: boolean
  onToggle: () => void
  projectPath: string | null
  scope: PromptSettingsScope
  onSaved: () => void
}) {
  const { t } = useTranslation('settings')
  const [editContent, setEditContent] = useState(() => getLocalizedContent(currentTemplate))
  const [legacyContent, setLegacyContent] = useState('')
  const [saving, setSaving] = useState(false)
  const [reviewingLegacy, setReviewingLegacy] = useState(false)
  const [saveResult, setSaveResult] = useState<{ type: 'success' | 'error'; msg: string } | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  const localizedContent = getLocalizedContent(currentTemplate)
  const [prevExpanded, setPrevExpanded] = useState(isExpanded)
  const [prevContent, setPrevContent] = useState(localizedContent)

  // Reset a closed editor before reopening it, including the legacy selection.
  if (isExpanded !== prevExpanded || localizedContent !== prevContent) {
    if (isExpanded) setEditContent(localizedContent)
    if (isExpanded !== prevExpanded) {
      setSaveResult(null)
      setReviewingLegacy(false)
    }
    setPrevExpanded(isExpanded)
    setPrevContent(localizedContent)
  }

  const content = reviewingLegacy ? legacyContent : editContent
  const setContent = reviewingLegacy ? setLegacyContent : setEditContent
  // 检查是否有被删除的变量
  const builtinContent = getLocalizedContent(builtinTemplate)
  const missingVars = Object.keys(builtinTemplate.variables).filter(
    (v) => builtinContent.includes(`{{${v}}}`) && !content.includes(`{{${v}}}`)
  )

  const sourceConf = SOURCE_CONFIG[source]
  const legacyTemplate = getLegacyGlobalPrompt(builtinTemplate.key)
  const canPublish = scope !== 'project' && source !== 'project'
  const canSaveProject = Boolean(projectPath) && scope !== 'platform'
  const canReset = (canPublish && source === 'global') || (canSaveProject && source === 'project')

  // 插入变量到光标位置
  const insertVariable = (varName: string) => {
    const textarea = textareaRef.current
    if (!textarea) return
    const start = textarea.selectionStart
    const end = textarea.selectionEnd
    const text = `{{${varName}}}`
    const newContent = content.slice(0, start) + text + content.slice(end)
    setContent(newContent)
    // 恢复光标
    requestAnimationFrame(() => {
      textarea.focus()
      textarea.setSelectionRange(start + text.length, start + text.length)
    })
  }

  // 保存到全局
  const handleSaveGlobal = async () => {
    if (!canPublish || reviewingLegacy) return
    const platform = getPromptTemplate(builtinTemplate.key, 'platform') ?? builtinTemplate
    const template = withoutOutputFormat(withEditedContent(platform, content))
    setSaving(true)
    setSaveResult(null)
    const approved = await confirm(t('prompts.publishGlobalQuestion'), {
      title: t('prompts.publishGlobalTitle'),
      confirmText: t('prompts.publishGlobalAction'),
    })
    if (!approved) {
      setSaving(false)
      return
    }
    const ok = await saveCustomPrompt(template)
    setSaving(false)
    setSaveResult(ok ? { type: 'success', msg: t('prompts.savedToGlobal') } : { type: 'error', msg: t('prompts.saveFailed') })
    if (ok) onSaved()
  }

  // 保存到项目
  const handleSaveProject = async () => {
    if (!projectPath || !canSaveProject) return
    const basis = reviewingLegacy && legacyTemplate ? legacyTemplate : currentTemplate
    const template = withoutOutputFormat(withEditedContent(basis, content))
    setSaving(true)
    setSaveResult(null)
    if (reviewingLegacy && !await confirm(t('prompts.assignLegacyQuestion'), { confirmText: t('prompts.assignLegacy') })) {
      setSaving(false)
      return
    }
    const { currentProject, loading } = useProjectStore.getState()
    if (loading || currentProject?.path !== projectPath) {
      setSaving(false)
      return
    }
    const ok = await saveProjectCustomPrompt(projectPath, template)
    setSaving(false)
    setSaveResult(ok ? { type: 'success', msg: t('prompts.savedToProject') } : { type: 'error', msg: t('prompts.saveFailed') })
    if (ok) {
      setReviewingLegacy(false)
      onSaved()
    }
  }

  // 恢复默认
  const handleReset = async () => {
    if (!canReset || reviewingLegacy) return
    setSaving(true)
    setSaveResult(null)
    const ok = source === 'project' && projectPath
      ? await deleteProjectCustomPrompt(projectPath, builtinTemplate.key)
      : source === 'global' && await deleteCustomPrompt(builtinTemplate.key)
    setSaving(false)
    setSaveResult(ok ? { type: 'success', msg: t('prompts.overrideRemoved') } : { type: 'error', msg: t('prompts.saveFailed') })
    if (ok) onSaved()
  }

  return (
    <div
      className="rounded-xl overflow-hidden transition-colors"
      style={{
        border: `1px solid ${isExpanded ? 'var(--color-accent)' : 'var(--color-border)'}`,
        backgroundColor: 'var(--color-panel)',
      }}
    >
      {/* 折叠头部 */}
      <button
        type="button"
        aria-expanded={isExpanded}
        className="w-full flex items-center gap-2.5 px-4 py-3 text-left transition-colors hover:bg-[var(--color-hover)] outline-none focus:outline-none"
        onClick={onToggle}
      >
        {isExpanded ? (
          <ChevronDown size={14} style={{ color: 'var(--color-text-muted)', flexShrink: 0 }} />
        ) : (
          <ChevronRight size={14} style={{ color: 'var(--color-text-muted)', flexShrink: 0 }} />
        )}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium" style={{ color: 'var(--color-text)' }}>
              {getPromptName(builtinTemplate.key)}
            </span>
            <span
              className="text-[0.65rem] px-1.5 py-0.5 rounded-full font-medium flex-shrink-0"
              style={{ color: sourceConf.color, backgroundColor: sourceConf.bg }}
            >
              {t(sourceConf.labelKey)}
            </span>
          </div>
          <p className="text-xs mt-0.5 truncate" style={{ color: 'var(--color-text-muted)' }}>
            {getPromptDescription(builtinTemplate.key)}
          </p>
        </div>
      </button>

      {/* 展开编辑区 */}
      {isExpanded && (
        <div className="px-4 pb-4 space-y-3" style={{ borderTop: '1px solid var(--color-border)' }}>
          {legacyTemplate && (
            <div className="flex flex-wrap items-center gap-2 pt-3 text-xs text-[var(--color-text-muted)]">
              <span>{t(scope === 'project' ? 'prompts.legacyPending' : 'prompts.legacyPlatformNotice')}</span>
              {scope === 'project' && <Button variant="outline" size="sm" disabled={saving} onClick={() => {
                if (!reviewingLegacy) setLegacyContent(getLocalizedContent(legacyTemplate))
                setReviewingLegacy(!reviewingLegacy)
              }}>
                {t(reviewingLegacy ? 'prompts.backToEffective' : 'prompts.inspectLegacy')}
              </Button>}
            </div>
          )}
          {/* 变量标签栏 */}
          <div className="pt-3">
            <p className="text-[0.68rem] font-medium mb-1.5" style={{ color: 'var(--color-text-muted)' }}>
              {t('prompts.availableVariables')}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {Object.entries(builtinTemplate.variables).map(([varName, desc]) => {
                const translatedDesc = getVariableDesc(varName, desc)
                return (
                  <button
                    type="button"
                    key={varName}
                    onClick={() => insertVariable(varName)}
                    disabled={saving}
                    title={translatedDesc}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[0.68rem] transition-colors hover:bg-[var(--color-accent)] hover:text-white outline-none focus:outline-none"
                    style={{
                      backgroundColor: 'var(--color-hover)',
                      color: 'var(--color-text-secondary)',
                      border: '1px solid var(--color-border)',
                    }}
                  >
                    <span className="max-w-[200px] truncate">{translatedDesc}</span>
                  </button>
                )
              })}
            </div>
          </div>

          {/* 编辑 textarea */}
          <div>
            <textarea
              ref={textareaRef}
              aria-label={getPromptName(builtinTemplate.key)}
              value={content}
              disabled={saving}
              onChange={(e) => {
                setContent(e.target.value)
                setSaveResult(null)
              }}
              className="w-full rounded-lg px-3 py-2.5 text-xs font-mono resize-y outline-none focus:outline-none"
              style={{
                backgroundColor: 'var(--color-editor-bg)',
                color: 'var(--color-text)',
                border: '1px solid var(--color-border)',
                minHeight: '200px',
                maxHeight: '500px',
                lineHeight: 1.6,
                transition: 'border-color 0.15s ease',
              }}
              onFocus={(e) => { e.currentTarget.style.borderColor = 'var(--color-accent)' }}
              onBlur={(e) => { e.currentTarget.style.borderColor = 'var(--color-border)' }}
              spellCheck={false}
            />
          </div>

          {/* 变量缺失警告 */}
          {missingVars.length > 0 && (
            <div
              className="flex items-start gap-2 px-3 py-2 rounded-lg text-xs"
              style={{ backgroundColor: 'rgba(245, 158, 11, 0.08)', color: '#f59e0b' }}
            >
              <AlertTriangle size={13} className="flex-shrink-0 mt-0.5" />
              <span>
                {t('prompts.missingVariablesWarning', { vars: missingVars.map(v => `{{${v}}}`).join(', ') })}
              </span>
            </div>
          )}

          <PromptPreview
            template={withEditedContent(reviewingLegacy && legacyTemplate ? legacyTemplate : currentTemplate, content)}
            builtinVariables={builtinTemplate.variables}
            scope={scope}
            source={reviewingLegacy ? 'legacy' : source}
          />

          {/* 操作按钮 */}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {canPublish && <Button
              variant="outline"
              size="sm"
              onClick={handleSaveGlobal}
              disabled={saving || reviewingLegacy}
              title={t('prompts.saveToGlobalTooltip')}
            >
              <Globe size={12} />
              {t('prompts.saveToGlobal')}
            </Button>}
            {scope !== 'platform' && <Button
              variant="outline"
              size="sm"
              onClick={handleSaveProject}
              disabled={saving || !canSaveProject}
              title={projectPath ? t('prompts.saveToProjectTooltip') : t('prompts.noProject')}
            >
              <FolderOpen size={12} />
              {t(reviewingLegacy ? 'prompts.assignLegacy' : 'prompts.saveToBook')}
            </Button>}
            {canReset && <Button
              variant="ghost"
              size="sm"
              onClick={handleReset}
              disabled={saving || reviewingLegacy}
            >
              <RotateCcw size={12} />
              {t('prompts.removeOverride')}
            </Button>}
          </div>

          {/* 保存结果反馈 */}
          {saveResult && (
            <div role={saveResult.type === 'error' ? 'alert' : 'status'}
              className={cn(
                'text-xs px-3 py-1.5 rounded-lg',
                saveResult.type === 'success'
                  ? 'bg-green-500/10 text-green-500 border border-green-500/20'
                  : 'bg-red-500/10 text-red-500 border border-red-500/20'
              )}
            >
              {saveResult.type === 'success' ? '✅ ' : '❌ '}
              {saveResult.msg}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function PromptPreview({ template, builtinVariables, scope, source }: {
  template: PromptTemplate
  builtinVariables: PromptTemplate['variables']
  scope: PromptSettingsScope
  source: keyof typeof SOURCE_CONFIG | 'legacy'
}) {
  const { t } = useTranslation('settings')
  const [open, setOpen] = useState(false)

  return (
    <details
      className="space-y-2 rounded-lg border border-[var(--color-border)] p-3 text-xs"
      onToggle={event => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer font-medium">{t('prompts.previewTitle')}</summary>
      {open && <>
        <p className="text-[var(--color-text-muted)]">{t('prompts.previewDescription')}</p>
        <p className="text-[var(--color-text-muted)]">
          {t(`prompts.previewScope.${scope}`)} · {t(source === 'legacy' ? 'prompts.legacySource' : SOURCE_CONFIG[source].labelKey)}
        </p>
        <h4 className="font-medium">{t('prompts.previewSystem')}</h4>
        <pre className="max-h-36 overflow-auto whitespace-pre-wrap break-words rounded bg-[var(--color-editor-bg)] p-2">{getLocalizedSystemRole(template) || t('prompts.previewEmptyRole')}</pre>
        <h4 className="font-medium">{t('prompts.previewUser')}</h4>
        <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded bg-[var(--color-editor-bg)] p-2">
          {renderPrompt(template, Object.fromEntries(Object.entries({ ...builtinVariables, ...template.variables }).map(([name, description]) => [
            name, t('prompts.previewValue', { label: getVariableDesc(name, description) }),
          ])))}
        </pre>
      </>}
    </details>
  )
}
