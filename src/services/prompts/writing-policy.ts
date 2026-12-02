import i18n from '../../i18n'
import type { PlatformPolicyKind } from '../../shared/platform-policy'
import { ipc } from '../ipc-client'

/** Platform-wide expression guidance. Books own their genre, voice and factual rules. */
const prosePolicy = {
  'zh-CN': `【平台正文基础】
按作者为本书设定的人称、视角和口吻写作。区分人物感知、判断和已确认事实，按章纲控制何时向读者披露信息。
从人物此刻在意的事选择细节。环境描写优先取对应场景的空间、物件或可感知的变化。有意营造气氛、留白或直接抒情都可以成立。
让情绪影响人物的注意、选择、措辞或沉默。对话保留各人的目的和措辞。句段长短随场景节奏变化。
减少重复的套话、无来源的感官拼贴和代替情节的空泛收束。按语境判断修辞和口语，固定句式偶尔出现无需机械删除。不要输出代写说明、对作者的招呼或生成标签。`,
  en: `【Platform prose baseline】
Follow the book's chosen person, viewpoint and voice. Distinguish perception, inference and established fact, and follow the outline's disclosure timing.
Select details for what the character cares about right now. Draw setting details from the place, objects and changes the viewpoint can perceive. Atmosphere, deliberate silence and direct emotion can all serve the scene.
Let emotion affect attention, choice, speech or silence. Preserve each speaker's intent and diction. Vary sentence and paragraph length with the scene.
Reduce repeated stock phrases, unsupported sensory collage, and vague endings that substitute for an event. Judge rhetoric in context. Omit assistant chatter, drafting commentary and generation tags.`,
  ru: `【Общие требования к прозе】
Следуйте выбранному автором лицу, точке зрения и голосу. Различайте восприятие, догадку и установленный факт. Раскрывайте сведения по плану главы.
Отбирайте детали с учётом того, что сейчас важно герою. Опирайтесь на предметы, пространство и доступные наблюдению перемены. Атмосфера, умолчание и прямое выражение чувства могут служить сцене.
Пусть чувства меняют внимание, выбор, речь или молчание. Сохраняйте индивидуальную речь персонажей. Соотносите длину фраз и абзацев с ритмом сцены.
Сокращайте повторяемые клише, необоснованные чувственные детали и пустые концовки. Оценивайте выражения в контексте. Уберите приветствия, комментарии о написании и служебные метки.`,
}

export function platformProsePolicy(): string {
  const language = i18n.language
  if (language?.startsWith('en')) return prosePolicy.en
  if (language?.startsWith('ru')) return prosePolicy.ru
  return prosePolicy['zh-CN']
}

const reviewPolicy = {
  'zh-CN': '【平台审稿基础】对照本章章纲、有效的前情与本书资料，检查因果、时间、位置、人物状态、物件转移、视角及披露。结合本书明示的规则和例外，定位原文并写明证据。资料不足时标明未核查。套话和表达建议只作提示。',
  en: "【Platform review baseline】 Check causality, time, location, character states, item transfers, viewpoint and disclosure against the chapter outline, established prior events and this book's materials. Cite passages and applicable rules, including exceptions. Mark unavailable evidence as unchecked. Treat stock expressions and style preferences as advice.",
  ru: '【Общие требования к проверке】 По плану главы, установленным предшествующим событиям и материалам этой книги проверьте причинность, время, места, состояния персонажей, переходы предметов, точку зрения и раскрытие информации. Цитируйте оригинал и применимые правила с исключениями. Отмечайте отсутствие данных. Стилистические замечания имеют рекомендательный характер.',
}

export function platformReviewPolicy(): string {
  const language = i18n.language
  if (language?.startsWith('en')) return reviewPolicy.en
  if (language?.startsWith('ru')) return reviewPolicy.ru
  return reviewPolicy['zh-CN']
}

export async function loadPlatformPolicy(kind: PlatformPolicyKind): Promise<string> {
  try {
    const entries = await ipc.invoke('policy:list')
    const terms = entries.filter(entry => entry.kind === kind).map(entry => `- ${entry.text}`)
    if (terms.length === 0) return ''
    const title = i18n.language?.startsWith('en') ? 'Published platform criteria'
      : i18n.language?.startsWith('ru') ? 'Опубликованные требования платформы' : '已发布的平台附加条文'
    return `【${title}】\n${terms.join('\n')}`
  } catch {
    // Older app hosts and browser fixtures may not implement the platform policy store.
    return ''
  }
}

/** Append only neutral shared policy to existing syntax/format instructions. */
export const PROSE_POLICY_TEMPLATE_KEYS = new Set([
  'first_chapter_draft',
  'next_chapter_draft',
  'refine_chapter',
  'refine_from_review',
  'deaify_polish',
])
