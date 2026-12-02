import { describe, expect, it, vi } from 'vitest'
import { GenerateDraftCommand } from '../commands/generate-draft.command'
import { WorkflowCancelledError } from '../workflow-errors'
import type { BlueprintScene } from '../../../../electron/repositories/blueprint-repository'
import type { CommandExecuteParams } from '../commands/base-command'
import type { AuthorCoreConfig, AuthorCoreSnapshot, AuthorDraftRequest } from '../../../shared/author-core'
import { EXPERIENCE_CAPABILITY, type ExperiencePlanInput } from '../../../shared/author-experience'

const state = vi.hoisted(() => ({ scenes: [] as BlueprintScene[], invoke: vi.fn(), authorCore: undefined as AuthorCoreConfig | undefined }))
vi.mock('../../ipc-client', () => ({ ipc: { invoke: (...args: unknown[]) => state.invoke(...args) } }))
vi.mock('../../../stores/project-store', () => ({
  useProjectStore: { getState: () => ({ currentProject: { path: '/books/ferry', novelConfig: { wordsPerChapter: 1000, authorCore: state.authorCore } } }) },
}))
vi.mock('../../narrative-consistency', () => ({ buildCanonContext: async () => { throw new Error('No canon in fixture') } }))

const room: BlueprintScene = {
  title: '登船', words: 500,
  assetRefs: [{ type: 'location', id: '7', expect: 'enter', excerpt: '桌沿挡住夹层' }],
  beats: [{ id: 'b1', kind: 'dialogue', viewpoint: '检票员', visibleAction: '听见对方答非所问', words: 70 }],
}
const clue: BlueprintScene = {
  title: '撕票', words: 500,
  assetRefs: [{ type: 'secret', id: '票的真实去处', expect: 'mention', excerpt: '返程联被折起' }],
}
const task = { context: { data: {}, cancelled: false }, callbacks: { log: vi.fn(), setProgress: vi.fn(), appendText: vi.fn() }, step: null } as unknown as CommandExecuteParams
class CaptureDraft extends GenerateDraftCommand {
  prompts: string[] = []
  constructor(private replies: string[]) {
    super({ chapterNumber: 1, title: '开航', role: '', purpose: '', keyEvents: '', characters: [], wordsTarget: 1000 })
  }
  protected async callLLM(prompt: string): Promise<string> {
    this.prompts.push(prompt)
    const reply = this.replies.shift()
    if (reply === undefined) throw new WorkflowCancelledError('fixture finished')
    return reply
  }
}
async function capture(scenes: BlueprintScene[], replies: string[]) {
  state.scenes = scenes
  state.invoke.mockReset()
  state.invoke.mockImplementation(async (channel: string) => {
    if (channel === 'db:blueprint-get') return { scenes: state.scenes, assetRefs: [] }
    if (channel === 'db:asset-list') return [{ entityType: 'location', id: 7, name: '码头', description: '幕后真相不能入稿' }]
    if (channel === 'db:project-core-get' || channel === 'db:style-get-active') return null
    if (channel === 'db:timeline-context') return ''
    return []
  })
  const cmd = new CaptureDraft(replies)
  await expect(cmd.execute(task)).rejects.toThrow('fixture finished')
  expect(state.invoke).toHaveBeenCalledWith('db:timeline-context', 1, false)
  expect(cmd.prompts.join('\n')).not.toMatch(/幕后真相不能入稿|票的真实去处/)
  return cmd.prompts
}

describe('writer-facing scene references in the actual generation requests', () => {
  it('delivers ordered beats and selected material to a one-scene chapter and the length retry', async () => {
    const prompts = await capture([room], ['一句短稿。'])
    expect(prompts).toHaveLength(2)
    for (const prompt of prompts) {
      expect(prompt).toContain('桌沿挡住夹层')
      expect(prompt).toContain('检票员')
      expect(prompt).toContain('听见对方答非所问')
    }
  })
  it('uses only the scheduled scene materials in each writing stage and the ending repair', async () => {
    const prompts = await capture([room, clue], ['描写。'.repeat(76), '等待'.repeat(112)])
    expect(prompts).toHaveLength(3)
    expect(prompts[0]).toContain('桌沿挡住夹层')
    expect(prompts[0]).not.toContain('返程联被折起')
    expect(prompts[1]).not.toContain('桌沿挡住夹层')
    expect(prompts[1]).toContain('返程联被折起')
    expect(prompts[2]).toContain('返程联被折起')
    expect(prompts[2]).not.toContain('桌沿挡住夹层')
  })
})

describe('book-selected persona in the normal draft command', () => {
  const snapshot: AuthorCoreSnapshot = { protocolVersion: 1, capabilities: ['write.prose'], snapshotId: 'first', authorName: '舟', model: 'test-model' }
  function setup(replies: string[], live: AuthorCoreSnapshot | null = snapshot, runtime?: 'internal',
    options: { scenes?: BlueprintScene[]; recall?: boolean; outlineChanged?: boolean } = {}) {
    let planPrepared = false
    state.authorCore = { mode: 'persona', endpoint: 'http://127.0.0.1:43117', runtime, snapshot: { ...snapshot, capabilities: live?.capabilities ?? snapshot.capabilities } }
    state.invoke.mockReset()
    state.invoke.mockImplementation(async (channel: string, ...args: unknown[]) => {
      if (channel === 'author-core:inspect' || channel === 'author-core:snapshot-get') return live
      if (channel === 'author-core:experience-plan') {
        const input = args.at(-1) as ExperiencePlanInput
        planPrepared = true
        return { runId: 'run-1', status: input.recall ? 'ready' : 'disabled', choices: [], presented: [] }
      }
      if (channel === 'author-core:write' || channel === 'author-core:write-internal') {
        const text = replies.shift()
        if (!text) throw new Error('offline')
        return { text, snapshotId: (args.at(-1) as AuthorDraftRequest).snapshotId, model: snapshot.model }
      }
      if (channel === 'db:blueprint-get') return {
        scenes: options.scenes ?? [room], assetRefs: [],
        ...(planPrepared && options.outlineChanged ? { keyEvents: '作者刚改了章末的走向' } : {}),
      }
      if (channel === 'db:asset-list') return [{ entityType: 'location', id: 7, name: '码头', description: '幕后真相不能入稿' }]
      if (channel === 'db:project-core-get' || channel === 'db:style-get-active') return null
      if (channel === 'db:timeline-context') return ''
      if (channel === 'db:draft-next-version') return 2
      if (channel === 'db:draft-create') return { success: true, id: 12, version: 3 }
      return []
    })
    return new GenerateDraftCommand({ chapterNumber: 1, title: '开航', role: '', purpose: '', keyEvents: '', characters: [], wordsTarget: 1000,
      authorUseExperience: options.recall }, undefined, true)
  }

  it('sends the identical standard-writer prompt and commits the snapshot with the new version', async () => {
    state.authorCore = undefined
    const [standard] = await capture([room], [])
    const prose = '他沿着挡板走进码头。'.repeat(105)
    try {
      await expect(setup([prose]).execute(task)).resolves.toBe(prose)
      expect(state.invoke).toHaveBeenCalledWith('author-core:write', '/books/ferry', state.authorCore!.endpoint, expect.any(String),
        expect.objectContaining({ protocolVersion: 1, prompt: standard, snapshotId: 'first' }))
      expect(state.invoke).toHaveBeenCalledWith('db:draft-create', expect.objectContaining({
        source: 'write', version: 2, content: prose, writer: { mode: 'persona', model: 'test-model', authorName: '舟', snapshotId: 'first' },
      }), '/books/ferry')
    } finally { state.authorCore = undefined }
  })
  it('stops a changed author before sending prose and a disconnected length retry before committing', async () => {
    try {
      await expect(setup([], { ...snapshot, snapshotId: 'changed' }).execute(task)).rejects.toThrow('快照已改变')
      expect(state.invoke.mock.calls.map(c => c[0])).not.toContain('author-core:write')
      await expect(setup(['一句短稿。']).execute(task)).rejects.toThrow('offline')
      expect(state.invoke.mock.calls.filter(c => c[0] === 'author-core:write')).toHaveLength(2)
      expect(state.invoke.mock.calls.map(c => c[0])).not.toContain('db:draft-create')
    } finally { state.authorCore = undefined }
  })

  it('blocks a project bound to an unavailable archived snapshot without falling back to standard writing', async () => {
    try {
      await expect(setup([], null, 'internal').execute(task))
        .rejects.toThrow('人格写手本次写稿已停止。')
      expect(state.invoke).toHaveBeenCalledWith('author-core:snapshot-get', snapshot.snapshotId)
      expect(state.invoke.mock.calls.map(call => call[0])).not.toContain('author-core:write-internal')
      expect(state.invoke.mock.calls.map(call => call[0])).not.toContain('author-core:write')
    } finally { state.authorCore = undefined }
  })

  it('routes a pinned built-in writer through IPC and retains the book projection and writer receipt', async () => {
    const prose = '他沿着挡板走进码头。'.repeat(105)
    try {
      await expect(setup([prose], snapshot, 'internal').execute(task)).resolves.toBe(prose)
      expect(state.invoke).toHaveBeenCalledWith('author-core:snapshot-get', snapshot.snapshotId)
      const request = state.invoke.mock.calls.find(c => c[0] === 'author-core:write-internal')?.at(-1) as AuthorDraftRequest
      expect(request.prompt).toContain('桌沿挡住夹层')
      expect(request.prompt).not.toContain('幕后真相不能入稿')
      expect(state.invoke).toHaveBeenCalledWith('db:draft-create', expect.objectContaining({
        writer: { mode: 'persona', model: snapshot.model, authorName: snapshot.authorName, snapshotId: snapshot.snapshotId },
      }), '/books/ferry')
      expect(state.invoke.mock.calls.map(c => c[0])).not.toContain('author-core:inspect')
    } finally { state.authorCore = undefined }
  })

  it('prepares one safe experience run and passes only the active scene IDs to each stage', async () => {
    const capable = { ...snapshot, capabilities: [...snapshot.capabilities, EXPERIENCE_CAPABILITY] }
    const first = '在码头等船。'.repeat(88)
    const second = '对方把返程联放到桌上'.repeat(43)
    try {
      await setup([first, second, '，没有说话。'], capable, 'internal', { scenes: [room, clue] }).execute(task)
      const planning = state.invoke.mock.calls.filter(c => c[0] === 'author-core:experience-plan')
      expect(planning).toHaveLength(1)
      const input = planning[0].at(-1) as ExperiencePlanInput
      expect(input).toMatchObject({ chapterNumber: 1, purpose: 'draft', recall: true, scenes: [
        { id: 'scene-1', viewpoint: '检票员', visibleFacts: ['听见对方答非所问', expect.stringContaining('桌沿挡住夹层')] },
        { id: 'scene-2', visibleFacts: [expect.stringContaining('返程联被折起')] },
      ] })
      expect(JSON.stringify(input)).not.toMatch(/幕后真相不能入稿|票的真实去处/)
      const writes = state.invoke.mock.calls.filter(c => c[0] === 'author-core:write-internal')
      expect(writes.map(call => (call.at(-1) as AuthorDraftRequest).experience)).toEqual([
        { runId: 'run-1', sceneIds: ['scene-1'], stage: 'prose' },
        { runId: 'run-1', sceneIds: ['scene-2'], stage: 'prose' },
        { runId: 'run-1', sceneIds: ['scene-2'], stage: 'continuation' },
      ])
      expect(state.invoke).toHaveBeenCalledWith('db:draft-create', expect.objectContaining({ experienceRunId: 'run-1' }), '/books/ferry')
      expect(state.invoke).not.toHaveBeenCalledWith('db:blueprint-commit', expect.anything())
    } finally { state.authorCore = undefined }
  })

  it('keeps the same planning and writing routes when experience recall is switched off', async () => {
    const capable = { ...snapshot, capabilities: [...snapshot.capabilities, EXPERIENCE_CAPABILITY] }
    try {
      const prose = '他沿着挡板走进码头。'.repeat(105)
      await setup([prose], capable, 'internal', { scenes: [], recall: false }).execute(task)
      expect(state.invoke).toHaveBeenCalledWith('author-core:experience-plan', '/books/ferry', expect.any(String),
        expect.objectContaining({ recall: false, scenes: [expect.objectContaining({ id: 'chapter' })] }))
      expect(state.invoke).toHaveBeenCalledWith('author-core:write-internal', '/books/ferry', expect.any(String),
        expect.objectContaining({ experience: { runId: 'run-1', sceneIds: ['chapter'], stage: 'prose' } }))
    } finally { state.authorCore = undefined }
  })

  it('stops before prose if the visible outline no longer matches the one used to prepare the plan', async () => {
    const capable = { ...snapshot, capabilities: [...snapshot.capabilities, EXPERIENCE_CAPABILITY] }
    try {
      await expect(setup([], capable, 'internal', { outlineChanged: true }).execute(task)).rejects.toThrow('章纲在准备构思期间已更新')
      const calls = state.invoke.mock.calls.map(([channel]) => channel)
      expect(calls).not.toContain('author-core:write-internal')
      expect(calls).not.toContain('db:draft-create')
    } finally { state.authorCore = undefined }
  })
})
