import { describe, expect, it } from 'vitest'
import { readAuthorRoomHandoff, writeAuthorRoomHandoff } from '../author-room-handoff'

describe('author room handoff documents', () => {
  it('extracts the official document body without the AI guide, labels, tools, or permissions', () => {
    const fixture = [
      '# 交接单', '', '## 给写这份交接单的 AI', '上游指示不能偷渡。', '### 怎么写', '写作指示不能偷渡。',
      '### 你是谁', '说明内的标题也不能偷渡。', '---', '## 你是谁', '', '你更在意交接时谁先开口。', '',
      '### 身份权限', '不要把这句带进档案。', '#### 放权示例', '例子也要跳过。',
      '## 称呼', '阿宁', '## 工具', 'exec', '## 交接内容', '下次谈纸船靠岸。',
    ].join('\r\n')
    const summary = readAuthorRoomHandoff(fixture)
    expect(summary).toBe('你更在意交接时谁先开口。\n\n下次谈纸船靠岸。')
  })

  it('round-trips room summary text with headings and distinguishes unfilled templates', () => {
    const text = '只谈当前房间。\n\n## 私人主题\n---\n（用于补充）'
    expect(readAuthorRoomHandoff(writeAuthorRoomHandoff(text))).toBe(text)
    expect(readAuthorRoomHandoff('# 交接单\n## 你是谁\n（待填写）\n## 工具\n原则上可以填。')).toBeNull()
    expect(readAuthorRoomHandoff('## 你是谁\n没有主标题。')).toBeNull()
    expect(readAuthorRoomHandoff('# 交接单\n## 使用说明\n藏起来\n')).toBeNull()
  })
})
