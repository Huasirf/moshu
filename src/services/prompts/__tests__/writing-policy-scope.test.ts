import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BUILTIN_PROMPTS,
  clearProjectCustomPrompts,
  getLegacyGlobalPrompt,
  getPromptSource,
  getPromptTemplate,
  loadCustomPrompts,
  loadProjectCustomPrompts,
  renderPrompt,
  saveCustomPrompt,
  saveProjectCustomPrompt,
} from '../../prompt-templates'
import { BasePromptBuilder } from '../prompt-builder'

const { files, pausedReads } = vi.hoisted(() => ({
  files: new Map<string, string>(),
  pausedReads: new Map<string, { entered: () => void; blocked: Promise<void> }>(),
}))

function pauseNextRead(path: string) {
  let entered!: () => void
  let resume!: () => void
  const started = new Promise<void>(resolve => { entered = resolve })
  const blocked = new Promise<void>(resolve => { resume = resolve })
  pausedReads.set(path, { entered, blocked })
  return { started, resume }
}

vi.mock('../../ipc-client', () => ({
  ipc: {
    isElectron: true,
    async invoke(channel: string, path: string, content?: string) {
      if (channel === 'config:get-moshu-home') return '/home'
      if (channel === 'fs:check-exists') return files.has(path) || [...files.keys()].some(key => key.startsWith(`${path}/`))
      if (channel === 'fs:list-dir') {
        return [...files.keys()].filter(key => key.startsWith(`${path}/`)).map(filePath => ({
          path: filePath,
          name: filePath.split('/').pop(),
          isDir: false,
        }))
      }
      if (channel === 'fs:read-file') {
        const result = { success: files.has(path), content: files.get(path) ?? '' }
        const barrier = pausedReads.get(path)
        if (barrier) {
          pausedReads.delete(path)
          barrier.entered()
          await barrier.blocked
        }
        return result
      }
      if (channel === 'fs:write-file' && content !== undefined) {
        files.set(path, content)
        return { success: true }
      }
      if (channel === 'fs:mkdir') return { success: true }
      throw new Error(channel)
    },
  },
}))

afterEach(async () => {
  clearProjectCustomPrompts()
  pausedReads.clear()
  files.clear()
  await loadCustomPrompts()
})

describe('writing and review policy scope', () => {
  const key = 'consistency_check'
  const builtin = BUILTIN_PROMPTS.find(template => template.key === key)!
  const globalPath = `/home/prompts/${key}.json`
  const archivePath = `/home/prompts/${key}.pending-assignment`
  const bookAPath = `/book-a/.moshu/prompts/${key}.json`
  const bookBPath = `/book-b/.moshu/prompts/${key}.json`
  const global = { ...builtin, content: '检查前后文是否一致' }
  const bookA = { ...builtin, content: '仅轮渡书：核对开航后的改签' }
  const bookB = { ...builtin, content: '仅钟楼书：核对午夜钟声的次数' }
  const old = { ...builtin, content: '必须遵守 1/4 铁律' }

  it('resolves the effective template by book and keeps the platform lookup independent', async () => {
    files.set(globalPath, JSON.stringify(global))
    files.set(bookAPath, JSON.stringify(bookA))
    files.set(bookBPath, JSON.stringify(bookB))
    await loadCustomPrompts()

    await loadProjectCustomPrompts('/book-a')
    expect(getPromptTemplate(key)?.content).toBe(bookA.content)
    expect(getPromptSource(key)).toBe('project')
    expect(getPromptTemplate(key, 'platform')?.content).toBe(global.content)
    expect(getPromptSource(key, 'platform')).toBe('global')

    await loadProjectCustomPrompts('/book-b')
    expect(getPromptTemplate(key)?.content).toBe(bookB.content)
    expect(getPromptSource(key)).toBe('project')
    expect(getPromptTemplate(key, 'platform')?.content).toBe(global.content)
    expect(getPromptSource(key, 'platform')).toBe('global')

    clearProjectCustomPrompts()
    expect(getPromptTemplate(key)?.content).toBe(global.content)
    expect(getPromptSource(key)).toBe('global')
  })

  it('retains the original pending legacy template across platform publication, book assignment, and reload', async () => {
    const original = JSON.stringify(old, null, 2) + '\n'
    files.set(globalPath, original)
    await loadCustomPrompts()
    expect(getLegacyGlobalPrompt(key)?.content).toBe(old.content)
    expect(getPromptTemplate(key, 'platform')).toBe(builtin)
    expect(getPromptSource(key, 'platform')).toBe('builtin')

    await loadProjectCustomPrompts('/book-a')
    expect(getPromptTemplate(key)).toBe(builtin)
    expect(await saveProjectCustomPrompt('/book-a', old)).toBe(true)
    expect(getPromptTemplate(key)?.content).toBe(old.content)
    expect(getPromptTemplate(key, 'platform')).toBe(builtin)

    expect(await saveCustomPrompt(global)).toBe(true)
    expect(files.get(archivePath)).toBe(original)
    await loadCustomPrompts()
    expect(getLegacyGlobalPrompt(key)?.content).toBe(old.content)
    expect(getPromptTemplate(key)?.content).toBe(old.content)
    expect(getPromptTemplate(key, 'platform')?.content).toBe(global.content)
    await loadProjectCustomPrompts('/book-b')
    expect(getPromptTemplate(key)?.content).toBe(global.content)
    expect(files.get(archivePath)).toBe(original)
  })

  it('drops deleted or emptied global and archive files from the cache after reloading', async () => {
    files.set(globalPath, JSON.stringify(global))
    files.set(archivePath, JSON.stringify(old))
    files.set(bookAPath, JSON.stringify(bookA))
    await loadCustomPrompts()
    await loadProjectCustomPrompts('/book-a')
    expect(getPromptTemplate(key, 'platform')?.content).toBe(global.content)
    expect(getLegacyGlobalPrompt(key)?.content).toBe(old.content)

    files.set(globalPath, '')
    files.delete(archivePath)
    await loadCustomPrompts()
    expect(getPromptTemplate(key, 'platform')).toBe(builtin)
    expect(getPromptSource(key, 'platform')).toBe('builtin')
    expect(getLegacyGlobalPrompt(key)).toBeUndefined()
    expect(getPromptTemplate(key)?.content).toBe(bookA.content)

    files.set(globalPath, JSON.stringify(global))
    await loadCustomPrompts()
    files.delete(globalPath)
    await loadCustomPrompts()
    expect(getPromptTemplate(key, 'platform')).toBe(builtin)
  })

  it('keeps the newer reload when an earlier read completes out of order', async () => {
    files.set(globalPath, JSON.stringify(global))
    const barrier = pauseNextRead(globalPath)
    const earlierReload = loadCustomPrompts()
    await barrier.started
    const replacement = { ...global, content: '新版：检查前后两章是否一致' }
    try {
      files.set(globalPath, JSON.stringify(replacement))
      await loadCustomPrompts()
      expect(getPromptTemplate(key, 'platform')?.content).toBe(replacement.content)
    } finally {
      barrier.resume()
      await earlierReload
    }
    expect(getPromptTemplate(key, 'platform')?.content).toBe(replacement.content)
  })

  it('does not overwrite a published template with a pending read of its old version', async () => {
    files.set(globalPath, JSON.stringify(global))
    await loadCustomPrompts()
    const barrier = pauseNextRead(globalPath)
    const earlierReload = loadCustomPrompts()
    await barrier.started
    const replacement = { ...global, content: '发布版：按规则检查前后文' }
    try {
      expect(await saveCustomPrompt(replacement)).toBe(true)
      expect(getPromptTemplate(key, 'platform')?.content).toBe(replacement.content)
    } finally {
      barrier.resume()
      await earlierReload
    }
    expect(getPromptTemplate(key, 'platform')?.content).toBe(replacement.content)
  })

  it('uses the neutral writing base on both rendering paths without legacy quotas', () => {
    const template = BUILTIN_PROMPTS.find(item => item.key === 'first_chapter_draft')!
    const draftTemplate = { ...template, content: '渡船离岸。', contentLocalized: undefined }
    const rendered = renderPrompt(draftTemplate, {})
    expect(new BasePromptBuilder(draftTemplate).build()).toBe(rendered)
    expect(rendered).toContain('平台正文基础')
    expect(rendered).not.toMatch(/全城公告|面板与装备|冷硬求生|1\/4铁律/)
  })
})
