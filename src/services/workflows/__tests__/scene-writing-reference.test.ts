import { describe, expect, it, vi } from 'vitest'
import { GenerateDraftCommand } from '../commands/generate-draft.command'
import { WorkflowCancelledError } from '../workflow-errors'
import type { BlueprintScene } from '../../../../electron/repositories/blueprint-repository'
import type { CommandExecuteParams } from '../commands/base-command'

const state = vi.hoisted(() => ({ scenes: [] as BlueprintScene[], invoke: vi.fn() }))
vi.mock('../../ipc-client', () => ({ ipc: { invoke: (...args: unknown[]) => state.invoke(...args) } }))
vi.mock('../../../stores/project-store', () => ({
  useProjectStore: { getState: () => ({ currentProject: { path: '/books/ferry', novelConfig: { wordsPerChapter: 1000 } } }) },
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
