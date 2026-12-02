export const AUTHOR_ROOM_HANDOFF_LIMIT = 2000

const roots = new Set(['交接单', 'handoff'])
const contents = new Set(['待续事项', '交接内容', '你是谁', '你自己', '人设', '设定', '她是谁', 'context'])
const ignored = /^(?:给写这份交接单的\s*ai|写给对面(?:的)?\s*ai|使用说明|怎么用|称呼|他叫我|怎么称呼|身份|身份权限|权限|角色权限|系统权限|工具|能用的工具|工具白名单|系统提示词|系统指令|instructions|identity|permissions|tools|name)$/iu
const placeholder = /^[（(][^（(]*[）)]$/u

export function readAuthorRoomHandoff(document: string): string | null {
  if (typeof document !== 'string' || document.length > 24_000) return null
  const lines = document.replace(/^\uFEFF/u, '').split(/\r\n?|\n/u)
  let hasRoot = false
  let section: 'include' | 'skip' | undefined
  let blockedDepth = 0
  let fence = ''
  const selected: string[] = []

  for (const line of lines) {
    const heading = !fence && /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/u.exec(line)
    if (heading) {
      const depth = heading[1].length
      const title = heading[2].trim().toLowerCase()
      if (depth === 1) {
        hasRoot = roots.has(title)
        section = undefined
        blockedDepth = 0
        continue
      }
      if (!hasRoot) continue
      if (blockedDepth && depth > blockedDepth) continue
      blockedDepth = 0
      if (depth === 2) section = contents.has(title) ? 'include' : 'skip'
      if (ignored.test(title)) blockedDepth = depth
      if (depth > 2 && section === 'include' && !blockedDepth) selected.push(line)
      continue
    }
    const fenceLine = /^ {0,3}(`{3,}|~{3,})/u.exec(line)?.[1]
    if (fenceLine && (!fence || fenceLine[0] === fence[0] && fenceLine.length >= fence.length)) fence = fence ? '' : fenceLine
    if (section !== 'include' || blockedDepth) continue
    if (line.startsWith('    ')) selected.push(line.slice(4))
    else if (!placeholder.test(line.trim()) && !/^\s*---+\s*$/u.test(line)) selected.push(line)
  }

  const summary = selected.join('\n').trim()
  return !fence && summary.length > 0 && summary.length <= AUTHOR_ROOM_HANDOFF_LIMIT ? summary : null
}

export function writeAuthorRoomHandoff(summary: string) {
  return '# 交接单\n\n## 待续事项\n\n' + summary.trim().split(/\r\n?|\n/u).map(line => '    ' + line).join('\n') + '\n'
}
