import { useState, useRef, useEffect, useLayoutEffect, useCallback, useMemo } from 'react'
import CodeMirror, { ReactCodeMirrorRef, EditorView, ViewUpdate, ExternalChange } from '@uiw/react-codemirror'
import { keymap, Decoration, type DecorationSet } from '@codemirror/view'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { languages } from '@codemirror/language-data'
import { EditorState, EditorSelection, StateEffect, StateField } from '@codemirror/state'
import { openSearchPanel, closeSearchPanel, search } from '@codemirror/search'
import { Sparkles, Bold } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { cn } from '../../lib/utils'
import { useLayoutStore } from '../../stores/layout-store'
import { useAgentStore } from '../../stores/agent-store'
import { closeSelectionEdit, generateSelectionEdit, openSelectionEdit, trackSelectionEdit, useSelectionEdit } from '../../services/selection-edit'
import { attachDraftSelection } from '../../services/selection-revision-client'
import SelectionEditPanel from './SelectionEditPanel'
import { countDraftWords } from '../../services/text-integrity'
import {
  takeEditorReveal, subscribeEditorReveal, resolveRevealRange, type EditorRevealRequest,
} from '../../services/editor-reveal'

// ===== 全局搜索跳转：定位并高亮命中 =====

const setRevealMark = StateEffect.define<{ from: number; to: number } | null>()
const revealMark = Decoration.mark({ class: 'cm-search-reveal' })

/** 命中高亮：用户一移动光标或修改文字就消失，不会一直挂在正文上 */
const revealMarkField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setRevealMark)) {
        const range = effect.value
        return range && range.to > range.from
          ? Decoration.set([revealMark.range(range.from, range.to)])
          : Decoration.none
      }
    }
    if (tr.docChanged || tr.selection) return Decoration.none
    return marks
  },
  provide: (field) => EditorView.decorations.from(field),
})

/** 把定位请求落到当前文档：光标放到命中开头、滚到视口中间并高亮命中 */
function applyReveal(view: EditorView, req: EditorRevealRequest) {
  // 请求可能在下一帧才处理，期间编辑器已被切走销毁
  if (!view.dom.isConnected) return
  const range = resolveRevealRange(view.state.doc.toString(), req)
  view.dispatch({
    selection: req.select && range.exact ? EditorSelection.range(range.from, range.to) : EditorSelection.cursor(range.from),
    effects: [
      setRevealMark.of(range.exact ? { from: range.from, to: range.to } : null),
      EditorView.scrollIntoView(range.from, { y: 'center' }),
    ],
  })
  view.focus()
}

export type CodeMirrorEditorProps = {
  content: string
  filePath?: string
  editable?: boolean
  onChange?: (content: string) => void
  onSave?: (content: string) => Promise<void> | void
  onCharCountChange?: (count: number) => void
  placeholder?: string
  hideStatusBar?: boolean
  mode?: 'document' | 'prose'
}

export default function CodeMirrorEditor({
  content,
  filePath,
  editable = true,
  onChange,
  onSave,
  onCharCountChange,
  mode = 'document',
}: CodeMirrorEditorProps) {
  const { t } = useTranslation('editors')
  const editorRef = useRef<ReactCodeMirrorRef>(null)
  const mountedView = useRef<EditorView | null>(null)
  const inlinePreview = useSelectionEdit(s => !!s.task && !s.task.prose && s.task.view === mountedView.current)
  useEffect(() => () => {
    if (mountedView.current) closeSelectionEdit(mountedView.current)
  }, [filePath])
  useEffect(() => {
    if (!editable && mountedView.current) closeSelectionEdit(mountedView.current)
  }, [editable])

  // 全局搜索定位：编辑器已挂载时由订阅立即处理；新开 / 切换 Tab 时在编辑器创建后处理
  const filePathRef = useRef(filePath)
  useLayoutEffect(() => { filePathRef.current = filePath }, [filePath])
  useEffect(() => {
    if (!filePath) return
    return subscribeEditorReveal((target) => {
      if (target !== filePath) return
      const view = editorRef.current?.view
      if (!view) return // 还没创建完：留给 handleCreateEditor
      const req = takeEditorReveal(filePath)
      if (req) applyReveal(view, req)
    })
  }, [filePath])
  const handleCreateEditor = useCallback((view: EditorView) => {
    mountedView.current = view
    const fp = filePathRef.current
    if (!fp) return
    const req = takeEditorReveal(fp)
    // 创建回调在 React 提交阶段里执行，等这次提交结束再派发。
    // 不用 requestAnimationFrame：窗口被遮挡 / 在后台时 rAF 会暂停，定位就一直不生效
    if (req) setTimeout(() => applyReveal(view, req), 0)
  }, [])

  const AI_ACTIONS = useMemo(() => [
    { key: 'refine', label: t('codeMirrorEditor.aiRefine'), color: 'text-blue-400', prompt: t('codeMirrorEditor.aiRefinePrompt') },
    { key: 'expand', label: t('codeMirrorEditor.aiExpand'), color: 'text-amber-400', prompt: t('codeMirrorEditor.aiExpandPrompt') },
    { key: 'continue', label: t('codeMirrorEditor.aiContinue'), color: 'text-purple-400', prompt: t('codeMirrorEditor.aiContinuePrompt') },
    { key: 'dialogue', label: t('codeMirrorEditor.aiDialogue'), color: 'text-emerald-400', prompt: t('codeMirrorEditor.aiDialoguePrompt') },
  ], [t])

  // 避免状态回路
  const lastEmittedContentRef = useRef(content)

  // 键入路径的字数回调做节流：字数展示不需要键级精度，
  // 逐键 setState 会让父组件（DraftEditor 工具栏等）每个按键整体重渲染
  const onCharCountChangeRef = useRef(onCharCountChange)
  useLayoutEffect(() => { onCharCountChangeRef.current = onCharCountChange }, [onCharCountChange])
  const charCountTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingCharCountRef = useRef<number | null>(null)
  const scheduleCharCount = useCallback((count: number) => {
    pendingCharCountRef.current = count
    if (charCountTimerRef.current != null) return
    charCountTimerRef.current = setTimeout(() => {
      charCountTimerRef.current = null
      if (pendingCharCountRef.current != null) {
        onCharCountChangeRef.current?.(pendingCharCountRef.current)
        pendingCharCountRef.current = null
      }
    }, 300)
  }, [])
  useEffect(() => () => {
    if (charCountTimerRef.current != null) clearTimeout(charCountTimerRef.current)
  }, [])

  // CodeMirror keeps the live edit buffer. Only a changed external value should reset the saved baseline.
  useEffect(() => {
    lastEmittedContentRef.current = content
    onCharCountChangeRef.current?.(countDraftWords(content))
  }, [content])

  // ===== Bubble Menu 逻辑 =====
  const [bubbleOpen, setBubbleOpen] = useState(false)
  const [bubblePos, setBubblePos] = useState({ top: 0, left: 0 })
  const [selectionRange, setSelectionRange] = useState<{ from: number, to: number } | null>(null)

  const handleUpdate = useCallback((v: ViewUpdate) => {
    if (v.docChanged) {
      trackSelectionEdit(v)
      const newText = v.state.doc.toString()
      lastEmittedContentRef.current = newText
      if (!v.transactions.some(transaction => transaction.annotation(ExternalChange))) onChange?.(newText)

      scheduleCharCount(countDraftWords(newText))
    }

    if (v.selectionSet || v.docChanged || v.geometryChanged) {
      const sel = v.state.selection.main
      if (sel.empty || sel.to - sel.from < 1) {
        setBubbleOpen(false)
        setSelectionRange(null)
      } else {
        setSelectionRange({ from: sel.from, to: sel.to })
        // 交由下方的 useEffect 进行精准防越界座标计算与位置同步
        setBubbleOpen(true)
      }
    }
  }, [onChange, scheduleCharCount])

  // 监听滚动与缩放，实时更新 Bubble Menu 坐标
  useEffect(() => {
    if (!bubbleOpen || !selectionRange || !editorRef.current?.view) return;

    const view = editorRef.current.view;
    const scrollDOM = view.scrollDOM;

    let rafId: number;

    const updatePosition = () => {
      const sel = window.getSelection()
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
        const coords = view.coordsAtPos(selectionRange.from)
        if (coords) {
          setBubblePos({ top: coords.top, left: coords.left })
        } else {
          setBubbleOpen(false)
        }
        return
      }

      const range = sel.getRangeAt(0)
      const rect = range.getBoundingClientRect()
      const viewRect = scrollDOM.getBoundingClientRect()

      // 判断选区是否整体完全在视口之外
      if (rect.bottom < viewRect.top || rect.top > viewRect.bottom || rect.width === 0) {
        setBubbleOpen(false)
        return
      }

      let top = rect.top - 5 // 与选区顶部有些许间距
      const left = rect.left + rect.width / 2

      // 当用户圈选了一大段并向下滚动时，如果选区顶部滚出了视区，
      // 我们让气泡悬浮在视区顶部边缘，直到选区底部也完全滚出视区。
      if (top < viewRect.top + 45) {
        top = Math.min(viewRect.top + 45, rect.bottom - 10)
      }

      setBubblePos({ top, left })
    }

    const onScrollOrResize = () => {
      if (rafId) cancelAnimationFrame(rafId)
      rafId = requestAnimationFrame(updatePosition)
    }

    scrollDOM.addEventListener('scroll', onScrollOrResize, { passive: true })
    window.addEventListener('resize', onScrollOrResize, { passive: true })

    // 初始化计算需要等待 CM 渲染映射完成，确保获取到正确的 DOM Range
    rafId = requestAnimationFrame(updatePosition)

    return () => {
      scrollDOM.removeEventListener('scroll', onScrollOrResize)
      window.removeEventListener('resize', onScrollOrResize)
      if (rafId) cancelAnimationFrame(rafId)
    }
  }, [bubbleOpen, selectionRange])

  // 主题配置
  const cmTheme = useMemo(() => EditorView.theme({
    "&": {
      height: "100%",
      // prose/document 都是写作场景，使用写作字体
      // 其他模式（如代码等）继承父元素 UI 字体
      fontSize: mode === 'prose' ? "16px" : "14px",
      backgroundColor: "transparent",
      fontFamily: (mode === 'prose' || mode === 'document') ? "var(--font-writing)" : "inherit"
    },
    ".cm-scroller": {
      overflow: "auto",
      paddingBottom: "100px",
      fontFamily: (mode === 'prose' || mode === 'document') ? "var(--font-writing)" : "inherit"
    },
    ".cm-content": {
      width: "100%",
      maxWidth: "800px",
      margin: "0 auto",
      padding: "40px",
      lineHeight: "1.8",
      color: "var(--color-text)",
    },
    "&.cm-focused": { outline: "none" },
    ".cm-cursor": { borderLeftColor: "var(--color-accent)", borderLeftWidth: "2px" },
    ".cm-activeLine": { backgroundColor: "transparent" },
    ".cm-selectionBackground, .cm-focused .cm-selectionBackground": { backgroundColor: "var(--color-hover) !important" },
    ".cm-line": { padding: "0" },
    // 全局搜索跳转后的命中高亮
    ".cm-search-reveal": {
      backgroundColor: "rgba(var(--color-accent-rgb), 0.32)",
      outline: "1px solid rgba(var(--color-accent-rgb), 0.75)",
      borderRadius: "2px",
    },
  }), [mode])

  // 构建扩展
  const extensions = useMemo(() => {
    const exts = [
      search({ top: true }),
      revealMarkField,
      EditorView.lineWrapping,
      keymap.of([
        {
          key: 'Tab',
          run: (target) => {
            if (target.state.readOnly) return false
            // 插入两个 em 空格（U+2003）= 2em = 标准中文首行缩进两字符宽
            // 使用 \u2003 而非 \u3000（全角空格），因为 em 空格在任何 Unicode 字体下
            // 都精确等于 1em，不依赖 CJK 字体加载
            target.dispatch({
              changes: { from: target.state.selection.main.head, insert: '\u2003\u2003' },
              selection: { anchor: target.state.selection.main.head + 2 }
            })
            return true
          }
        }
      ]),
      // 汉化 Search / UI 文本（涵盖官方大小写所有变种）
      EditorState.phrases.of({
        "Find": t('codeMirrorEditor.search.find'),
        "find": t('codeMirrorEditor.search.find'),
        "Replace": t('codeMirrorEditor.search.replace'),
        "replace": t('codeMirrorEditor.search.replace'),
        "Replace all": t('codeMirrorEditor.search.replaceAll'),
        "replace all": t('codeMirrorEditor.search.replaceAll'),
        "Next": t('codeMirrorEditor.search.next'),
        "next": t('codeMirrorEditor.search.next'),
        "Previous": t('codeMirrorEditor.search.previous'),
        "previous": t('codeMirrorEditor.search.previous'),
        "All": t('codeMirrorEditor.search.all'),
        "all": t('codeMirrorEditor.search.all'),
        "Match case": t('codeMirrorEditor.search.matchCase'),
        "match case": t('codeMirrorEditor.search.matchCase'),
        "Regexp": t('codeMirrorEditor.search.regexp'),
        "regexp": t('codeMirrorEditor.search.regexp'),
        "by word": t('codeMirrorEditor.search.byWord'),
        "By word": t('codeMirrorEditor.search.byWord'),
        "Close": t('codeMirrorEditor.search.close'),
        "close": t('codeMirrorEditor.search.close')
      })
    ]
    if (mode === 'document') {
      exts.push(markdown({ base: markdownLanguage, codeLanguages: languages }))
    }
    return exts
  }, [mode, t])

  function startEdit(instruction = '', action = '') {
    const view = editorRef.current?.view
    if (!editable || !view || view.state.readOnly) return
    openSelectionEdit(view, filePath, mode === 'prose', instruction, action === 'continue' ? 'after' : 'replace')
    if (mode === 'prose') useLayoutStore.getState().openRightPanel('agent')
    setBubbleOpen(false)
    if (instruction) void generateSelectionEdit(useAgentStore.getState().getActiveConversation()?.modelId ?? undefined)
  }

  // 固定 basicSetup 内存引用，防止 React 每次渲染生成新对象导致内部扩展被重载（搜索框消失的罪魁祸首）
  const cmBasicSetup = useMemo(() => ({
    lineNumbers: false,
    foldGutter: false,
    dropCursor: false,
    allowMultipleSelections: false,
    indentOnInput: false,
    highlightActiveLine: false,
    highlightActiveLineGutter: false,
    searchKeymap: true,
  }), [])

  return (
    <div className="relative h-full flex flex-col min-h-0"
      onKeyDownCapture={(e) => {
        // 全局捕获 Ctrl+F 实现搜索框 Toggle（解决搜索框内焦点时快捷键失效的问题）
        // Ctrl+Shift+F 是全局搜索，放行给 App 的全局快捷键
        if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'f') {
          e.preventDefault()
          e.stopPropagation()
          const view = editorRef.current?.view
          if (view) {
            const searchPanel = view.dom.querySelector('.cm-search')
            if (searchPanel) {
              closeSearchPanel(view)
              view.focus()
            } else {
              openSearchPanel(view)
            }
          }
        }
      }}
      onKeyDown={(e) => {
        // 捕获 Cmd+S 保存
        if ((e.metaKey || e.ctrlKey) && e.key === 's') {
          e.preventDefault()
          onSave?.(lastEmittedContentRef.current)
        }
      }}>
      <div className="flex-1 relative min-h-0 overflow-hidden">
        <div className="absolute inset-0">
          <CodeMirror
            ref={editorRef}
            value={content}
            height="100%"
            className="h-full"
            theme={cmTheme}
            extensions={extensions}
            readOnly={!editable}
            basicSetup={cmBasicSetup}
            onUpdate={handleUpdate}
            onCreateEditor={handleCreateEditor}
          />
        </div>
      </div>

      {inlinePreview && <div className="absolute inset-x-2 bottom-2 z-40 max-h-[70%] overflow-y-auto rounded border border-[var(--color-border)] bg-[var(--color-panel)] shadow-lg"><SelectionEditPanel /></div>}
      {editable && mode === 'prose' && !selectionRange && (
        <button type="button" className="absolute right-3 bottom-2 rounded border border-[var(--color-border)] bg-[var(--color-panel)] px-2 py-1 text-xs text-[var(--color-text-muted)]"
          onMouseDown={e => e.preventDefault()} onClick={() => startEdit()}>{t('selectionEdit.cursor')}</button>
      )}
      {/* Bubble Menu */}
      {editable && !inlinePreview && bubbleOpen && bubblePos.top !== 0 && (
        <div
          className="fixed z-50 flex items-center gap-0.5 p-1 rounded-xl border select-none shadow-xl transform -translate-x-1/2 -translate-y-full"
          style={{
            top: bubblePos.top,
            left: bubblePos.left,
            backgroundColor: 'var(--color-sidebar)',
            borderColor: 'var(--color-border)',
          }}
          onMouseDown={(e) => e.preventDefault()} // 防止编辑器失焦
        >
              {mode === 'document' && (
                <>
                  <button
                    className="p-1 rounded"
                    style={{ color: 'var(--color-text-secondary)' }}
                    onMouseEnter={e => (e.currentTarget.style.backgroundColor = 'var(--color-hover)')}
                    onMouseLeave={e => (e.currentTarget.style.backgroundColor = 'transparent')}
                    onClick={() => {
                      // document模式下的格式转换
                      if (selectionRange && editorRef.current?.view) {
                        const view = editorRef.current.view
                        const text = view.state.sliceDoc(selectionRange.from, selectionRange.to)
                        view.dispatch({
                          changes: { from: selectionRange.from, to: selectionRange.to, insert: `**${text}**` }
                        })
                      }
                    }}
                  ><Bold size={14} /></button>
                  <div className="w-[1px] h-3 mx-1" style={{ backgroundColor: 'var(--color-border)' }} />
                </>
              )}
              <div
                className="flex items-center gap-0.5 pl-0.5 pr-1 text-[10px]"
                style={{ color: 'var(--color-text-muted)' }}
              >
                <Sparkles size={11} />AI
              </div>
              <button className="px-1.5 py-1 text-xs text-[var(--color-accent)]" onClick={() => startEdit()}>{t('selectionEdit.title')}</button>
              {mode === 'prose' && filePath?.startsWith('moshu://draft/') && <button
                type="button" className="px-1.5 py-1 text-xs text-[var(--color-accent)]" onClick={() => {
                  const view = editorRef.current?.view
                  if (!view) return
                  const { from, to } = view.state.selection.main
                  if (attachDraftSelection(filePath, view.state.doc.toString(), { from, to, text: view.state.sliceDoc(from, to) })) setBubbleOpen(false)
                }}>{t('agentThread.attachSelection', { ns: 'panels' })}</button>}
              {AI_ACTIONS.map(action => (
                <button
                  key={action.key}
                  className={cn('p-1.5 rounded flex items-center gap-1 transition-colors', action.color)}
                  onMouseEnter={e => (e.currentTarget.style.backgroundColor = 'var(--color-hover)')}
                  onMouseLeave={e => (e.currentTarget.style.backgroundColor = 'transparent')}
                  onClick={() => startEdit(action.prompt, action.key)}
                >
                  <span className="text-[10px] tracking-widest">{action.label}</span>
                </button>
              ))}
        </div>
      )}
    </div>
  )
}
