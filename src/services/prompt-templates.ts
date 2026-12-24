/**
 * 墨枢 内置 Prompt 模板库
 *
 * 包含全流程创作所需的全部提示词模板
 * 支持三级覆盖：内置 → 全局自定义 → 项目级覆盖
 *
 * 架构生成 Prompt 来源于 AI_NovelGenerator 项目（经专业优化）
 */

import i18n from '../i18n'
import { platformProsePolicy, platformReviewPolicy, PROSE_POLICY_TEMPLATE_KEYS } from './prompts/writing-policy'

export interface PromptTemplate {
  /** 模板唯一标识 */
  key: string
  /** 显示名称（i18n key: promptTemplates.{key}.name） */
  name: string
  /** 用途说明（i18n key: promptTemplates.{key}.description） */
  description: string
  /** 模板内容（支持 {{变量}} 插值）— 中文默认 */
  content: string
  /** 不可编辑的系统约束（输出格式、JSON schema 等），渲染时自动追加到 content 末尾 */
  systemSuffix?: string
  /** LLM system message 角色定位（由模板统一定义，command 不再硬编码） */
  systemRole?: string
  /** 可用变量列表 */
  variables: Record<string, string>
  /** Localized content overrides keyed by locale */
  contentLocalized?: Record<string, string>
  /** Localized systemRole overrides */
  systemRoleLocalized?: Record<string, string>
  /** Localized systemSuffix overrides */
  systemSuffixLocalized?: Record<string, string>
  /** Explicitly published to the platform by the author after the scope split. */
  scopeVersion?: 1
}

/** 获取翻译后的模板名称 */
export function getPromptName(key: string): string {
  return i18n.t(`promptTemplates.${key}.name`, { ns: 'settings' })
}

/** 获取翻译后的模板描述 */
export function getPromptDescription(key: string): string {
  return i18n.t(`promptTemplates.${key}.description`, { ns: 'settings' })
}

/** Получить локализованное содержимое промпта */
export function getLocalizedContent(template: PromptTemplate): string {
  const lang = i18n.language
  return template.contentLocalized?.[lang] || template.contentLocalized?.[lang.split('-')[0]] || template.content
}

/** Получить локализованную системную роль */
export function getLocalizedSystemRole(template: PromptTemplate): string {
  const lang = i18n.language
  return template.systemRoleLocalized?.[lang] || template.systemRoleLocalized?.[lang.split('-')[0]] || template.systemRole || ''
}

/** Add platform basics beside task-specific output instructions. */
export function getEffectiveSystemSuffix(template: PromptTemplate): string {
  const builtinTemplate = BUILTIN_PROMPTS.find(p => p.key === template.key)
  return [
    PROSE_POLICY_TEMPLATE_KEYS.has(template.key) ? platformProsePolicy() : '',
    template.key === 'consistency_check' ? platformReviewPolicy() : '',
    builtinTemplate ? getLocalizedSystemSuffix(builtinTemplate) : '',
  ].filter(Boolean).join('\n\n')
}

/** Получить локализованный системный суффикс */
export function getLocalizedSystemSuffix(template: PromptTemplate): string {
  const lang = i18n.language
  return template.systemSuffixLocalized?.[lang] || template.systemSuffixLocalized?.[lang.split('-')[0]] || template.systemSuffix || ''
}

/** 章节标题命名规范 — 蓝图/滚动刷新/逆向推演共用，保证全书标题风格统一 */
const CHAPTER_TITLE_RULES = `【章节命名规则（必须遵守）】
- 长度 2-5 个汉字，优先 2-4 字。
- 优先具体意象：地点、物件、动作、状态、事件（如：禁区、破碎城、破界瞳、破局）。
- 主题式标题（如：弱者的特权）全卷最多 3 次，且不超过 5 字。
- 禁止：副标题、标点符号、疑问句、剧透结局、四字以上成语、"XX之路/XX之始/XX的XX"模板。
- 同一卷内不得重复使用同一个核心词；连续两章不得使用同一结构。
- 只返回标题本身，不要引号，不要"第X章"前缀。`

/** 允许用户自定义编辑的模板 Key 列表（其余为系统模板，不可编辑） */
export const EDITABLE_PROMPT_KEYS: string[] = [
  'generate_global_config',
  'premise',
  'character_dynamics',
  'world_building',
  'synopsis',
  'first_chapter_draft',
  'next_chapter_draft',
  'refine_chapter',
  'consistency_check',
  'analyze_writing_style',
  'refine_from_review',
  'deaify_polish',
  'foreshadow_extract',
]

/** 全部内置 Prompt 模板 */
export const BUILTIN_PROMPTS: PromptTemplate[] = [

  // ================================================================
  // AI 一键配置生成
  // ================================================================
  {
    key: 'generate_global_config',
    name: '全文配置生成',
    description: '根据用户一句话灵感，生成完整的小说配置 JSON',
    systemRole: '你是一位入行十年的顶尖网文主编与白金大神作家，擅长从一句话灵感中提炼完整的商业小说配置。',
    variables: {
      user_idea: '用户输入的灵感/想法',
      number_of_chapters: '计划总章数',
      word_number: '每章计划字数',
    },
    content: `基于作者提供的一句话点子或初步脑洞，请按照当今最成熟、最具商业霸榜潜力的网文核心结构，扩展并补全一部小说的全局爆款设定。

作者初步脑洞：
{{user_idea}}

小说规模（重要！请严格根据此参数设计节奏）：
- 计划总章数：{{number_of_chapters}} 章
- 每章字数：{{word_number}} 字
- 全书总字数约：{{number_of_chapters}} × {{word_number}} 字

【核心任务要求】
1. 深度挖掘商业价值：提取强烈的"爽点"、"情绪痛点"，构建极具张力的起承转合。
2. 专业化设定：应用"角色图谱"和"三维世界观"理念，杜绝假大空，所有设定必须为推动情节和产生直接冲突服务。
3. 契合市场：如果作者未指定基础类型，请推断一个最契合的爆火类型。
4. 节奏定制：globalGuidance 中的前/中/后期章节区间、小/中/大高潮频率，必须严格基于【{{number_of_chapters}} 章】的实际规模推算，禁止使用与实际章数不符的数字。
5. 智能推荐：根据类型和题材推荐最合适的故事结构和叙事视角。`,
    systemSuffix: `【输出格式限制】
- 必须以标准的 JSON 格式返回，确保匹配以下结构。

【JSON 字段结构】
{
    "genre": "主类型（玄幻/仙侠/都市/科幻/历史/悬疑/游戏/军事/奇幻/武侠/现实/其他）",
    "targetAudience": "受众目标（男频/女频/通用/短篇）",
    "subGenre": "细分子类型及核心标签（如：末日废土、苟道流、权谋、大女主逆袭）",
    "plotStructure": "故事结构（three_act=三幕结构 / heros_journey=英雄之旅 / save_the_cat=节拍表 / kishotenketsu=起承转合 / multi_thread=多线叙事 / freeform=自由结构，根据类型推荐最合适的）",
    "narrativePOV": "叙事视角（third_limited=第三人称有限视角 / first_person=第一人称 / third_omniscient=第三人称全知视角 / multi_pov=多视角轮换，根据类型推荐最合适的）",
    "coreOutline": "核心大纲（不少于150字，含：主角的致命危机/开局困境、必须完成的核心目标、终极大危机、主要爽点起伏）",
    "worldSetting": "独特的背景设定（物理维度、权力断层、核心资源争夺机制）",
    "goldenFinger": "核心卖点与金手指体系（获取方式、具体功能、进阶成长路径、副作用/限制）",
    "protagonistProfile": "主角人设档案（极具反差的性格弱点、表面伪装标签、核心驱动力：物质目标+深层灵魂渴望）",
    "globalGuidance": "全局写作指导与核心禁忌（严格基于{{number_of_chapters}}章规模：前/中/后期各占多少章、小/中/大高潮的具体章节频率、严禁触碰的毒点）",
    "writingStyle": "文风配置（不少于100字，涵盖：叙述节奏快慢与场景切换频率、描写密度偏好、对话风格与口语化程度、用词偏好古风/现代/专业术语、情感基调热血/冷峻/诙谐/沉重、标志性修辞手法与过渡技巧。请根据类型和受众推荐最匹配的写作风格）"
}`,
    contentLocalized: {
      en: `Based on the author's one-line idea or initial concept, please expand and complete a novel's global bestseller configuration following the most mature and commercially dominant web novel core structure.

Author's initial concept:
{{user_idea}}

Novel scale (IMPORTANT! Design pacing strictly according to these parameters):
- Planned total chapters: {{number_of_chapters}}
- Words per chapter: {{word_number}}
- Approximate total word count: {{number_of_chapters}} × {{word_number}} words

【Core Requirements】
1. Deep commercial value mining: Extract powerful "satisfaction points" and "emotional pain points" to build a compelling setup-development-twist-resolution arc.
2. Professional-grade settings: Apply "character graph" and "3D worldbuilding" principles. All settings must serve plot progression and direct conflict — no empty filler.
3. Market fit: If the author hasn't specified a base genre, infer the most commercially explosive type.
4. Pacing customization: The early/mid/late chapter ranges and minor/medium/major climax frequencies in globalGuidance must be strictly calculated based on the actual scale of [{{number_of_chapters}} chapters]. Do not use numbers that contradict the actual chapter count.
5. Smart recommendations: Recommend the most suitable story structure and narrative POV based on the genre and theme.`,
      ru: `Основываясь на одной идее или начальном наброске автора, пожалуйста, расширьте и дополньте глобальную конфигурацию романа-бестселлера, следуя самой зрелой и коммерчески доминирующей структуре веб-романа.

Начальная идея автора:
{{user_idea}}

Масштаб романа (ВАЖНО! Пacing проектируйте строго по этим параметрам):
- Плановое количество глав: {{number_of_chapters}}
- Слов в главе: {{word_number}}
- Примерная общая длина: {{number_of_chapters}} × {{word_number}} слов

【Основные требования】
1. Глубокая挖掘 коммерческой ценности: извлекайте мощные «точки удовлетворения» и «эмоциональные болевые точки» для построения захватывающей арки завязки-развития-кульминации-развязки.
2. Профессиональные настройки: применяйте принципы «карты персонажей» и «3D-мировоззрения». Все настройки должны служить продвижению сюжета и созданию прямых конфликтов — никакой пустой воды.
3. Соответствие рынку: если автор не указал базовый жанр, угадайте самый коммерчески взрывной тип.
4. Кастомизация темпа: диапазоны глав начальной/средней/финальной частей и частота малых/средних/крупных кульминаций в globalGuidance должны быть строго рассчитаны по фактическому масштабу [{{number_of_chapters}} глав]. Не используйте цифры, противорящие реальному количеству глав.
5. Умные рекомендации: рекомендуйте наиболее подходящую структуру故事 и повествовательную точку зрения на основе жанра и темы.`
    },
    systemRoleLocalized: {
      en: 'You are a top-tier web novel editor and platinum-selling author with ten years of industry experience, skilled at distilling a one-line idea into a complete commercial novel configuration.',
      ru: 'Вы — ведущий редактор веб-романов и платиновый автор с десятилетним опытом, искусно превращающий одну идею в полную коммерческую конфигурацию романа.'
    },
  },


  // ================================================================
  // 架构生成 — 四步流水线
  // ================================================================

  {
    key: 'premise',
    name: '故事前提',
    description: '故事架构第一步：提炼故事前提（Story Premise），浓缩全书的核心卖点与冲突链',
    systemRole: '你是一位顶尖的网络小说策划专家与故事架构师。',
    variables: {
      genre: '小说类型',
      sub_genre: '细分类型',
      topic: '核心主题/故事简介',
      target_audience: '目标受众',
      number_of_chapters: '总章数',
      word_number: '每章字数',
      core_setting: '世界观基盘设定',
      golden_finger: '核心金手指/卖点',
      protagonist_profile: '主角人设',
      global_guidance: '全局写作要求',
      step_guidance: '作者对本步骤的补充指导（可选）',
      reference_works: '参考作品（可选）',
    },
    content: `请提炼本书的故事前提（Story Premise）。这是一本【{{genre}}】（细分类别：{{sub_genre}}）小说。

【核心设定参数】
- 核心大纲：{{topic}}
- 目标受众：{{target_audience}}
- 预期篇幅：约{{number_of_chapters}}章（每章{{word_number}}字）
- 世界观基盘：{{core_setting}}
- 核心金手指/系统：{{golden_finger}}
- 主角核心人设：{{protagonist_profile}}
- 全局写作要求与禁忌：{{global_guidance}}

【生成任务】
请生成一份 300-500 字的结构化故事前提，严格按以下四个小节输出：

## 一句话前提（Logline）
用 30-50 字极度浓缩全书核心："当 [主角身份] 遭遇 [触发事件]，必须 [核心行动] 否则 [灾难后果]。"

## 核心冲突链
展开描述：主角的初始困境 → 打破平衡的触发事件 → 核心主线目标 → 主要阻碍势力。（约 100 字）

## 金手指定位
详细说明：金手指的获取方式 → 核心机制与功能 → 与世界观规则的交互点 → 进阶路线与限制/代价。（约 100-150 字）

## 悬念骨架
描述：显性冲突线（当前最大威胁）+ 隐藏主线暗示（终极悬念/深层真相）。（约 100 字）

【要求】
1. 金手指必须是推动情节的核心手段，要具体描述其独特机制，不要泛泛而谈。
2. 必须体现主角基于设定的核心欲望或执念。
3. 冲突链必须包含显性敌人与深层危机两个层次。
4. 严格避开全局写作要求与禁忌中的毒点。
5. 使用上述 Markdown 小节标题分隔，不要添加额外解释。

【参考作品风格（如有，调性与节奏可参考以下作品）】
{{reference_works}}`,
    systemSuffix: `★【作者对本步骤的额外指导（如有，最高优先级）】★：
{{step_guidance}}`,
    contentLocalized: {
      en: `Please distill the story premise for this novel. This is a [{{genre}}] novel (sub-genre: {{sub_genre}}).

【Core Setting Parameters】
- Core outline: {{topic}}
- Target audience: {{target_audience}}
- Expected length: approximately {{number_of_chapters}} chapters ({{word_number}} words each)
- Worldbuilding foundation: {{core_setting}}
- Golden finger / core selling point: {{golden_finger}}
- Protagonist profile: {{protagonist_profile}}
- Global writing requirements and prohibitions: {{global_guidance}}

【Generation Task】
Generate a 300–500 word structured story premise, strictly following these four sections:

## One-Line Premise (Logline)
Condense the entire novel's core in 30–50 words: "When [protagonist identity] encounters [triggering event], they must [core action] or else [catastrophic consequence]."

## Core Conflict Chain
Elaborate: protagonist's initial dilemma → the event that shatters equilibrium → core main-line objective → primary antagonistic forces. (~100 words)

## Golden Finger Positioning
Detail: how the golden finger is obtained → core mechanics and functions → interaction points with world rules → progression paths and limitations/costs. (~100–150 words)

## Suspense Skeleton
Describe: the overt conflict line (current biggest threat) + hidden main-line hints (ultimate mystery / deep truth). (~100 words)

【Requirements】
1. The golden finger must be a core plot-driving mechanism — describe its unique mechanics in detail, no vague hand-waving.
2. Must embody the protagonist's core desire or obsession derived from their setting.
3. The conflict chain must include both an overt enemy and a deeper crisis.
4. Strictly avoid any prohibited elements listed in global writing requirements.
5. Use the Markdown section headings above as separators; do not add extra commentary.

【Reference Works (if any — match tone and pacing)】
{{reference_works}}`,
      ru: `Пожалуйста, сформулируйте сюжетную посылку для этого романа. Это роман жанра [{{genre}}] (поджанр: {{sub_genre}}).

【Параметры основных настроек】
- Основной конспект: {{topic}}
- Целевая аудитория: {{target_audience}}
- Ожидаемый объём: примерно {{number_of_chapters}} глав (по {{word_number}} слов в каждой)
- Фундамент мироздания: {{core_setting}}
- Золотой палец / ключевая фишка: {{golden_finger}}
- Профиль главного героя: {{protagonist_profile}}
- Глобальные требования и запреты на написание: {{global_guidance}}

【Задание по генерации】
Создайте структурированную сюжетную посылку из 300–500 слов, строго следуя четырём разделам:

## Однострочная посылка (Логлайн)
Уместите ядро всего романа в 30–50 слов: «Когда [идентичность героя] сталкивается с [триггерным событием], он должен [ключевое действие], иначе [катастрофическое последствие].»

## Цепь основных конфликтов
Разверните: начальная дилемма героя → событие, разрушающее равновесие → основная главная цель → главные противостоящие силы. (~100 слов)

## Позиционирование золотого пальца
Детализируйте: способ получения золотого пальца → основные механики и функции → точки взаимодействия с правилами мира → пути развития и ограничения/цена. (~100–150 слов)

## Каркас интриги
Опишите: линия явного конфликта (текущая главная угроза) + скрытые подсказки основной линии (тайна финала / глубинная правда). (~100 слов)

【Требования】
1. Золотой палец должен быть ключевым двигателем сюжета — опишите его уникальные механики подробно, без абстрактных общих фраз.
2. Должно отражаться основное желание или одержимость героя, вытекающие из его сеттинга.
3. Цепь конфликтов должна включать как явного врага, так и более глубокую угрозу.
4. Строго избегайте любых запрещённых элементов из глобальных требований.
5. Используйте заголовки разделов выше как разделители; не добавляйте лишних комментариев.

【Эталонные произведения (если есть — ориентируйтесь на тон и ритм)】
{{reference_works}}`
    },
    systemRoleLocalized: {
      en: 'You are a top-tier web novel planning expert and story architect.',
      ru: 'Вы — ведущий эксперт по планированию веб-романов и архитектор сюжетов.'
    },
  },

  {
    key: 'character_dynamics',
    name: '角色图谱',
    description: '故事架构第二步：构建核心角色关系网与角色弧光',
    systemRole: '你是一位顶尖的网络小说策划专家与故事架构师。',
    variables: {
      premise: '故事前提',
      genre: '小说类型',
      protagonist_profile: '主角人设',
      golden_finger: '金手指体系',
      world_building: '世界观设定',
      number_of_chapters: '总章数',
      global_guidance: '全局写作要求',
      step_guidance: '作者对本步骤的补充指导（可选）',
      reference_works: '参考作品（可选）',
    },
    content: `请基于故事前提为本书塑造一个极具戏剧张力的核心角色图谱。

【参考参数】
- 小说类型：{{genre}}
- 故事前提：{{premise}}
- 主角预设档案：{{protagonist_profile}}
- 金手指体系：{{golden_finger}}
- 世界观背景：{{world_building}}
- 预期篇幅：约{{number_of_chapters}}章
- 全局写作要求与禁忌：{{global_guidance}}

【生成任务】
围绕主角，根据小说篇幅（{{number_of_chapters}}章）设计合理数量的核心角色（短篇3-4人，中长篇4-6人）。角色切忌脸谱化。请生成包含以下结构的角色图谱：

1. 【第一核心：主角】
- 表面追求与终极渴望（根据档案补全性格的明暗两面）
- 标志性外貌特征（衣着、气质、独特标志等）
- 金手指使用风格（基于「{{golden_finger}}」的具体机制，设计独特的使用习惯或战斗/升级策略）
- 灵魂软肋与蜕变预期（角色弧光起始点 → 终点）

2. 【核心角色阵营】
为每位角色提供：姓名/代号、身份背景、标志性外貌特征、与主角的关系张力、暗藏秘密。
角色设计原则（非固定模板，根据故事需要灵活配置）：
- 至少 1 位与主角有深度羁绊的盟友/伙伴（互补而非附庸）
- 至少 1 位与主角理念对立的竞争者/对手（有自己的正当动机）
- 可选：1 位隐藏变数/灰色角色（立场不定，可能带来反转）
- 可选：根据故事需要增加导师、阴谋家、势力代言人等

3. 【核心矛盾交织网】
简述所有角色如何因为世界观下的生存压力、资源争夺或信念冲突产生不可避免的碰撞。

【要求】
1. 主角必须严格符合主角档案基调，不可偏离。
2. 所有角色的设计必须贴合「{{genre}}」类型的读者期待。
3. 默认避免圣母、降智反派或纯工具人（除非作者明确要求）。
4. 仅返回角色图谱文本，不要任何客套话。

【参考作品风格（如有，调性与节奏可参考以下作品）】
{{reference_works}}`,
    systemSuffix: `★【作者对本步骤的额外指导（如有，最高优先级）】★：
{{step_guidance}}`,
    contentLocalized: {
      en: `Based on the story premise, create a highly dramatic core character map for this novel.

【Reference Parameters】
- Novel genre: {{genre}}
- Story premise: {{premise}}
- Protagonist profile: {{protagonist_profile}}
- Golden finger system: {{golden_finger}}
- Worldbuilding: {{world_building}}
- Expected length: approximately {{number_of_chapters}} chapters
- Global writing requirements: {{global_guidance}}

【Generation Task】
Design a reasonable number of core characters around the protagonist, proportional to the novel's length (3–4 for short stories, 4–6 for medium/long works). Characters must avoid being one-dimensional. Generate a character map with the following structure:

1. 【The Core: Protagonist】
- Surface desires vs. ultimate yearning (flesh out both light and dark sides of the personality)
- Signature physical traits (clothing, aura, distinctive marks, etc.)
- Golden finger usage style (based on the specific mechanics of "{{golden_finger}}", design unique usage habits or combat/leveling strategies)
- Soul vulnerability and transformation arc (starting point → endpoint)

2. 【Core Character Camp】
For each character provide: name/code, background, signature physical traits, tension in their relationship with the protagonist, hidden secrets.
Character design principles (flexible, not a rigid template — configure based on story needs):
- At least 1 ally/partner with deep bonds to the protagonist (complementary, not subordinate)
- At least 1 rival/opponent with opposing ideologies (who has their own legitimate motivations)
- Optional: 1 hidden wild card / morally grey character (unpredictable allegiance, potential for twists)
- Optional: add mentor, mastermind, faction spokesperson, etc. as the story requires

3. 【Core Conflict Web】
Briefly describe how all characters inevitably clash due to survival pressures, resource competition, or ideological conflict within the world.

【Requirements】
1. Protagonist must strictly match the protagonist profile's tone — no deviations.
2. All character designs must fit reader expectations for the "{{genre}}" genre.
3. By default avoid saintly sages, idiotic villains, or pure utility characters (unless the author explicitly requests them).
4. Return only the character map text — no pleasantries.

【Reference Works (if any)】
{{reference_works}}`,
      ru: `На основе сюжетной посылки создайте максимально драматичную карту ключевых персонажей для этого романа.

【Параметры для справки】
- Жанр романа: {{genre}}
- Сюжетная посылка: {{premise}}
- Профиль главного героя: {{protagonist_profile}}
- Система золотого пальца: {{golden_finger}}
- Мироздание: {{world_building}}
- Ожидаемый объём: примерно {{number_of_chapters}} глав
- Глобальные требования к написанию: {{global_guidance}}

【Задание по генерации】
Спроектируйте разумное количество ключевых персонажей вокруг героя, пропорциональное объёму романа (3–4 для коротких историй, 4–6 для средних/длинных). Персонажи должны избегать шаблонности. Создайте карту персонажей со следующей структурой:

1. 【Ядро: Главный герой】
- Поверхностные желания vs. глубинная тоска (раскройте обе стороны личности — светлую и тёмную)
- Характерные внешние черты (одежда, аура, уникальные приметы и т.д.)
- Стиль использования золотого пальца (на основе конкретных механик «{{golden_finger}}» придумайте уникальные привычки использования или боевую/прогрессирующую стратегию)
- Душевная уязвимость и арка трансформации (начальная точка → конечная)

2. 【Лагерь ключевых персонажей】
Для каждого персонажа укажите: имя/код, предысторию, характерные внешние черты, напряжённость в отношениях с героем, скрытые тайны.
Принципы проектирования (гибкие, а не шаблон — настраивайте по потребностям истории):
- Как минимум 1 союзник/партнёр с глубокой связью с героем (дополняющий, а не подчинённый)
- Как минимум 1 соперник/противник с противоположными идеологиями (имеющий свои обоснованные мотивы)
- По желанию: 1 скрытый wild card / морально серый персонаж (непредсказуемая позиция, потенциал для переворотов)
- По желанию: добавьте наставника, интригана, представителя фракции и т.д. по необходимости

3. 【Сеть основных конфликтов】
Кратко опишите, как все персонажи неизбежно сталкиваются из-за давления выживания, конкуренции за ресурсы или идеологических противоречий в мире.

【Требования】
1. Главный герой должен строго соответствовать тону профиля — никаких отклонений.
2. Все персонажи должны соответствовать ожиданиям читателей жанра «{{genre}}».
3. По умолчанию избегайте безоговорочно святых, тупых злодеев или чисто функциональных персонажей (если автор явно не попросил).
4. Возвращайте только текст карты персонажей — никаких вступлений.

【Эталонные произведения (если есть)】
{{reference_works}}`
    },
    systemRoleLocalized: {
      en: 'You are a top-tier web novel planning expert and story architect.',
      ru: 'Вы — ведущий эксперт по планированию веб-романов и архитектор сюжетов.'
    },
  },

  {
    key: 'world_building',
    name: '世界观构建',
    description: '故事架构第三步：构建自带冲突引擎的世界观矩阵',
    systemRole: '你是一位顶尖的网络小说策划专家与故事架构师。',
    variables: {
      premise: '故事前提',
      genre: '小说类型',
      core_setting: '世界观基盘',
      golden_finger: '金手指体系',
      protagonist_profile: '主角人设',
      global_guidance: '全局写作要求',
      step_guidance: '作者对本步骤的补充指导（可选）',
    },
    content: `请将基础设定转化为能直接引发冲突的"剧情游乐场"。

【参考参数】
- 小说类型：{{genre}}
- 故事前提：{{premise}}
- 核心世界观设定：{{core_setting}}
- 金手指体系：{{golden_finger}}
- 主角定位：{{protagonist_profile}}
- 全局写作要求与禁忌：{{global_guidance}}

【生成任务】
请基于核心世界观，根据「{{genre}}」类型的特点，构建以下三个维度的世界观设定。每个设定都必须"自带冲突点"，能直接驱动情节。

1. 【核心规则与体系漏洞】
- 本世界运转的核心规则是什么？（根据类型可以是：修炼体系、科技等级、社会制度、超自然法则等）
- 规则中的绝对优势是什么？主角的金手指「{{golden_finger}}」如何在这套规则下占据独特的非对称优势？

2. 【阶层断层与资源战场】
- 这个世界里存在哪些不可调和的势力/阶层/阵营对立？
- 最稀缺的核心资源是什么？它是如何分配的？主角处于什么位置，需要向谁争夺？

3. 【隐喻与深层危机】
- 世界背后的终极灾变或最大谜团是什么？
- 有什么流传的禁忌、历史谎言或被掩盖的真相，恰好与主角的命运产生交汇？

【要求】
1. 所有设定必须围绕「{{genre}}」题材的核心看点，不要写无法融入正文的废话设定。
2. 金手指与世界规则的交互必须具体、可操作，避免泛泛而谈。
3. 严格遵循全局写作要求与禁忌，禁止崩坏。
4. 仅返回世界观设定文本，不要生成任何无关代码或解释。

`,
    systemSuffix: `★【作者对本步骤的额外指导（如有，最高优先级）】★：
{{step_guidance}}`,
    contentLocalized: {
      en: `Transform the base settings into a "plot playground" that directly generates conflict.

【Reference Parameters】
- Novel genre: {{genre}}
- Story premise: {{premise}}
- Core worldbuilding: {{core_setting}}
- Golden finger system: {{golden_finger}}
- Protagonist positioning: {{protagonist_profile}}
- Global writing requirements: {{global_guidance}}

【Generation Task】
Based on the core worldbuilding and the characteristics of the "{{genre}}" genre, construct world settings across the following three dimensions. Every element must "carry built-in conflict points" that directly drive the plot.

1. 【Core Rules & System Exploits】
- What are the fundamental rules governing this world? (Depending on genre: cultivation system, technology tiers, social structure, supernatural laws, etc.)
- What is the absolute advantage within these rules? How does the protagonist's golden finger "{{golden_finger}}" create a unique asymmetric edge within this system?

2. 【Class Fractures & Resource Battlegrounds】
- What irreconcilable faction/class/factional oppositions exist in this world?
- What is the scarcest core resource? How is it distributed? Where does the protagonist stand, and who must they compete against?

3. 【Metaphor & Hidden Crisis】
- What is the ultimate catastrophe or greatest mystery behind this world?
- Are there forbidden knowledge, historical lies, or suppressed truths that happen to intersect with the protagonist's destiny?

【Requirements】
1. All settings must revolve around the core appeal of the "{{genre}}" genre — no empty settings that can't be woven into the narrative.
2. The interaction between golden finger and world rules must be specific and actionable — no vague generalities.
3. Strictly follow global writing requirements and prohibitions.
4. Return only the worldbuilding text — no irrelevant code or explanations.`,
      ru: `Преобразуйте базовые настройки в «сюжетную площадку», непосредственно порождающую конфликты.

【Параметры для справки】
- Жанр романа: {{genre}}
- Сюжетная посылка: {{premise}}
- Основное мироздание: {{core_setting}}
- Система золотого пальца: {{golden_finger}}
- Позиционирование героя: {{protagonist_profile}}
- Глобальные требования к написанию: {{global_guidance}}

【Задание по генерации】
На основе основного мироздания и характеристик жанра «{{genre}}» постройте настройки мира по трём измерениям. Каждый элемент должен «нести встроенные точки конфликта», непосредственно движущие сюжет.

1. 【Основные правила и уязвимости системы】
- Каковы фундаментальные правила, управляющие этим миром? (В зависимости от жанра: система культивации, уровни технологии, социальная структура, сверхъестественные законы и т.д.)
- Какое абсолютное преимущество существует в рамках этих правил? Как золотой палец героя «{{golden_finger}}» создаёт уникальное асимметричное преимущество в этой системе?

2. 【Классовые разломы и ресурсные арены】
- Какие непримиримые противостояния фракций/классов/лагерей существуют в этом мире?
- Какой ресурс является самым дефицитным? Как он распределяется? Где находится герой и с кем ему приходится конкурировать?

3. 【Метафора и скрытый кризис】
- Какова终极ная катастрофа или величайшая тайна, стоящая за этим миром?
- Существуют ли запретные знания, историческая ложь или скрытая правда, которая пересекается с судьбой героя?

【Требования】
1. Все настройки должны вращаться вокруг ключевой привлекательности жанра «{{genre}}» — никаких пустых настроек, которые нельзя вплести в повествование.
2. Взаимодействие золотого пальца и правил мира должно быть конкретным и применимым — никаких абстрактных общих фраз.
3. Строго следуйте глобальным требованиям и запретам на написание.
4. Возвращайте только текст мироздания — никакого лишнего кода или пояснений.`
    },
    systemRoleLocalized: {
      en: 'You are a top-tier web novel planning expert and story architect.',
      ru: 'Вы — ведущий эксперт по планированию веб-романов и архитектор сюжетов.'
    },
  },

  {
    key: 'synopsis',
    name: '情节大纲',
    description: '故事架构第四步：整合所有碎片，按用户选择的故事结构模式生成情节大纲',
    systemRole: '你是一位顶尖的网络小说策划专家与故事架构师。',
    variables: {
      premise: '故事前提',
      character_dynamics: '角色图谱',
      world_building: '世界观',
      genre: '小说类型',
      number_of_chapters: '总章数',
      word_number: '每章字数',
      plot_structure_guide: '故事结构详细指导（由系统根据用户选择的结构模式动态注入）',
      narrative_pov: '叙事视角描述',
      global_guidance: '全局写作要求',
      step_guidance: '作者对本步骤的补充指导（可选）',
    },
    content: `请将前序生成的所有碎片整合为全书的情节大纲。

【核心资产】
- 小说类型：{{genre}}
- 叙事视角：{{narrative_pov}}
- 故事前提：{{premise}}
- 角色图谱：{{character_dynamics}}
- 世界观矩阵：{{world_building}}
- 全局写作要求与禁忌：{{global_guidance}}

【篇幅参数（极其重要！结构节点必须严格基于此）】
- 计划总章数：{{number_of_chapters}} 章
- 每章字数：{{word_number}} 字
- 全书总字数约：{{number_of_chapters}} × {{word_number}} 字

【故事结构模式——严格按以下结构组织大纲】
{{plot_structure_guide}}

【生成任务】
严密推演涵盖全书的情节大纲。写"结构拐点"而非细纲。请根据「{{genre}}」类型的核心看点调整节奏策略。

【要求】
1. 结构节点的章节区间必须基于【{{number_of_chapters}}章】的实际规模标注具体范围，禁止使用与实际章数不符的数字。
2. 每个结构节点都要提到"具体会发生什么事"，不能泛泛而谈。
3. 节奏策略要匹配「{{genre}}」类型（如爽文侧重打脸与升级节奏，悬疑侧重线索与反转，言情侧重情感与误会）。
4. 叙事视角为「{{narrative_pov}}」，大纲设计时需考虑视角限制对信息揭露、悬念制造的影响。
5. 绝不能触碰全局写作要求与禁忌中的毒点。
6. 仅返回情节大纲纯文本，禁止一切废话或旁白。

`,
    systemSuffix: `★【作者对本步骤的额外指导（如有，最高优先级）】★：
{{step_guidance}}`,
    contentLocalized: {
      en: `Integrate all prior outputs into a complete plot synopsis for the entire novel.

【Core Assets】
- Novel genre: {{genre}}
- Narrative POV: {{narrative_pov}}
- Story premise: {{premise}}
- Character dynamics: {{character_dynamics}}
- Worldbuilding matrix: {{world_building}}
- Global writing requirements: {{global_guidance}}

【Scale Parameters (CRITICAL! Structural beats must be based on these)】
- Planned total chapters: {{number_of_chapters}}
- Words per chapter: {{word_number}}
- Approximate total word count: {{number_of_chapters}} × {{word_number}} words

【Story Structure Model — organize the outline strictly according to this structure】
{{plot_structure_guide}}

【Generation Task】
Rigorously derive a plot synopsis covering the entire novel. Write "structural turning points," not a detailed scene-by-scene outline. Adjust pacing strategy based on the core appeal of the "{{genre}}" genre.

【Requirements】
1. Chapter ranges for structural beats must be labeled with specific ranges based on the actual scale of [{{number_of_chapters}} chapters]. Do not use numbers that contradict the actual chapter count.
2. Each structural beat must specify "what exactly will happen" — no vague generalities.
3. Pacing strategy must match the "{{genre}}" genre (e.g., power fantasy focuses on face-slapping and leveling rhythm; mystery focuses on clues and reversals; romance focuses on emotion and misunderstandings).
4. The narrative POV is "{{narrative_pov}}" — the outline design must account for how POV limitations affect information reveal and suspense creation.
5. Never violate any prohibitions listed in global writing requirements.
6. Return only the plot synopsis as plain text — no filler or narration.`,
      ru: `Объедините все предыдущие выходы в полный сюжетный синопсис на весь роман.

【Основные активы】
- Жанр романа: {{genre}}
- Точка зрения повествования: {{narrative_pov}}
- Сюжетная посылка: {{premise}}
- Динамика персонажей: {{character_dynamics}}
- Матрица мироздания: {{world_building}}
- Глобальные требования к написанию: {{global_guidance}}

【Параметры масштаба (КРИТИЧНО! Структурные узлы должны строиться на основе этих данных)】
- Плановое количество глав: {{number_of_chapters}}
- Слов в главе: {{word_number}}
- Примерная общая длина: {{number_of_chapters}} × {{word_number}} слов

【Модель структуры истории — организуйте конспект строго по этой структуре】
{{plot_structure_guide}}

【Задание по генерации】
Строгий вывод сюжетного конспекта на весь роман. Пишите «структурные поворотные точки», а не подробный посценарный план. Корректируйте стратегию темпа на основе ключевой привлекательности жанра «{{genre}}».

【Требования】
1. Диапазоны глав для структурных узлов должны быть обозначены конкретными диапазонами на основе фактического масштаба [{{number_of_chapters}} глав]. Не используйте цифры, противорящие реальному количеству глав.
2. Каждый структурный узел должен указывать, «что именно произойдёт» — никаких абстрактных общих фраз.
3. Стратегия темпа должна соответствовать жанру «{{genre}}» (например, фэнтези силы делает акцент на унижении врагов и ритме прокачки; детектив — на уликах и поворотах; романтика — на эмоциях и недопонимании).
4. Точка зрения повествования — «{{narrative_pov}}» — при проектировании конспекта учитывайте, как ограничения точки зрения влияют на раскрытие информации и создание интриги.
5. Никогда не нарушайте запреты из глобальных требований к написанию.
6. Возвращайте только текст сюжетного конспекта — никакой воды или авторских ремарок.`
    },
    systemRoleLocalized: {
      en: 'You are a top-tier web novel planning expert and story architect.',
      ru: 'Вы — ведущий эксперт по планированию веб-романов и архитектор сюжетов.'
    },
  },



  // ================================================================
  // 章节蓝图生成
  // ================================================================

  {
    key: 'chapter_blueprint',
    name: '章节蓝图生成（全量）',
    description: '基于全书架构一次性生成所有章节的详细蓝图',
    systemRole: '你是一位经验丰富的网文架构师，擅长设计精密的章节蓝图。',
    variables: {
      novel_architecture: '完整故事架构（故事前提+角色图谱+世界观+情节大纲）',
      number_of_chapters: '总章数',
      global_guidance: '全局写作要求',
      genre: '小说类型',
      pacing_guidance: '节奏/风格指导（可选）',
    },
    content: `请基于我们此前推演出的【全书架构引擎】，为本书生成从第1章到第{{number_of_chapters}}章的具体"保姆级执行目录细纲"。

【核心防偏离守则】
- 小说题材：{{genre}}
- 全局写作要求与禁忌：{{global_guidance}}（这是绝对不能触碰的底线！）

【全书架构数据池】
{{novel_architecture}}

按本书题材与作者节奏安排事件、视角和情绪的变化。每章明确承接状态、事件因果与落点；悬念、留白、高点或阶段收束取决于章纲目标。

【输出格式规定】
${CHAPTER_TITLE_RULES}

严格且仅按以下 JSON 数组格式输出每一章：

{
  "blueprints": [
    {
      "chapterNumber": 1,
      "title": "符合【章节命名规则】的标题",
      "purpose": "本章主角最想解决的一件事",
      "characters": ["本章互动的要人A", "要人B"],
      "keyEvents": "写清人物、地点、行动、阻力、转折和结果",
      "suspenseHook": "一句话说明结尾留了什么悬念",
      "userGuidance": "与本章有关的书内规则、事实、视角和需要延后披露的信息"
    },
    {
      "chapterNumber": 2
    }
  ]
}

要求：
- 每章的 keyEvents 控制在 100-150 字以内，信息密度必须极高。
- userGuidance 记录本章实际用到的规则和状态变化，无则留空；明确写出适用条件和例外。
- 仅给出最终的 JSON 文本，不要任何客套解释。

★【作者节奏/风格指导（如有，最高优先级）】★：
{{pacing_guidance}}`,
    contentLocalized: {
      en: `Based on our previously derived [Full Novel Architecture Engine], generate a detailed "comprehensive execution blueprint" for chapters 1 through {{number_of_chapters}}.

【Core Anti-Divergence Rules】
- Novel genre: {{genre}}
- Global writing requirements: {{global_guidance}} (this is the absolute bottom line!)

【Full Novel Architecture Data Pool】
{{novel_architecture}}

Follow this book's genre and pacing. Track the starting state, character choices, cause and effect, and the ending beat for every chapter.

【Output Format】
Output each chapter strictly and exclusively in the following JSON array format:

{
  "blueprints": [
    {
      "chapterNumber": 1,
      "title": "An engaging title",
      "purpose": "The one thing the protagonist most wants to resolve this chapter",
      "characters": ["Key person A interacting this chapter", "Person B"],
      "keyEvents": "写清人物、地点、行动、阻力、转折和结果",
      "suspenseHook": "One sentence describing the cliffhanger left at the end"
    },
    {
      "chapterNumber": 2
    }
  ]
}

Requirements:
- Keep each chapter's keyEvents within 100–150 words with maximum information density.
- Output only the final JSON text — no pleasantries or explanations.

★【Author Pacing/Style Guidance (if any, HIGHEST PRIORITY)】★:
{{pacing_guidance}}`,
      ru: `На основе ранее выведенного [Полного архитектурного движка романа] создайте подробный «комплексный план выполнения» для глав 1–{{number_of_chapters}}.

【Правила предотклонения от основы】
- Жанр романа: {{genre}}
- Глобальные требования к написанию: {{global_guidance}} (это абсолютный запрет!)

【Пул данных архитектуры романа】
{{novel_architecture}}

Следуйте жанру и ритму этой книги. Укажите исходное положение, выбор героев, причинность и итог каждой главы.

【Формат вывода】
Выведите каждую главу строго и исключительно в следующем формате JSON-массива:

{
  "blueprints": [
    {
      "chapterNumber": 1,
      "title": "Интересный заголовок",
      "purpose": "То, что герой хочет решить больше всего в этой главе",
      "characters": ["Ключевой персонаж A", "Персонаж B"],
      "keyEvents": "写清人物、地点、行动、阻力、转折和结果",
      "suspenseHook": "Одно предложение, описывающее интригу конца главы"
    }
  ]
}

Требования:
- Удерживайте keyEvents каждой главы в пределах 100–150 слов с максимальной плотностью информации.
- Выводите только финальный JSON — никаких вступлений или объяснений.

【Руководство автора по темпу/стилю (если есть, ВЫСШИЙ ПРИОРИТЕТ)】★:
{{pacing_guidance}}`
    },
    systemRoleLocalized: {
      en: 'You are an experienced web novel architect skilled at designing precise chapter blueprints.',
      ru: 'Вы — опытный архитектор веб-романов, искусно проектирующий точные планы глав.'
    },
  },

  {
    key: 'chapter_blueprint_chunk',
    name: '章节蓝图续写（分块）',
    description: '在已有目录基础上续写后续章节蓝图，支持分块生成',
    systemRole: '你是一位经验丰富的网文架构师，擅长设计精密的章节蓝图。',
    variables: {
      novel_architecture: '完整故事架构（故事前提+角色图谱+世界观+情节大纲）',
      chapter_list: '已生成的章节列表（最近100章）',
      number_of_chapters: '总章数',
      n: '起始章节号',
      m: '结束章节号',
      global_guidance: '全局写作要求',
      genre: '小说类型',
      pacing_guidance: '节奏/风格指导（可选）',
    },
    content: `请基于【全书架构引擎】与【已生成的目录进度】，为接下来的 第{{n}}章到第{{m}}章 生成极其严密的"保姆级执行目录细纲"。

【核心防偏离守则】
- 小说题材：{{genre}}
- 全书规模：共 {{number_of_chapters}} 章
- 全局写作要求与禁忌：{{global_guidance}}（这是绝对不能触碰的底线！）

【全书架构数据池】
{{novel_architecture}}

【前置剧情进度与连贯性检查】
以下是前置章节（简略截取，以防遗忘主线进度）：
{{chapter_list}}

【本次生成任务：接力推演】
请紧密承接上面最后一章的情节，继续严密推演 第{{n}}章 到 第{{m}}章。
按本书题材与作者节奏安排事件、视角和情绪的变化。每章明确承接状态、事件因果与落点；悬念、留白、高点或阶段收束取决于章纲目标。

【输出格式规定】
${CHAPTER_TITLE_RULES}

严格且仅按以下 JSON 数组格式输出每一章：

{
  "blueprints": [
    {
      "chapterNumber": n,
      "title": "符合【章节命名规则】的标题",
      "purpose": "本章主角最想解决的一件事",
      "characters": ["本章互动的要人A", "要人B"],
      "keyEvents": "写清人物、地点、行动、阻力、转折和结果",
      "suspenseHook": "结尾留的钩子",
      "userGuidance": "与本章有关的书内规则、事实、视角和需要延后披露的信息"
    }
  ]
}

要求：
- 严格遵循上下文连贯，不要前后矛盾。
- userGuidance 记录本章实际用到的规则和状态变化，无则留空；明确写出适用条件和例外。
- 仅给出最终的 JSON 文本，不要解释。

★【作者节奏/风格指导（如有，最高优先级）】★：
{{pacing_guidance}}`,
    contentLocalized: {
      en: `Based on the [Full Novel Architecture Engine] and the [Existing Blueprint Progress], generate an extremely detailed "comprehensive execution blueprint" for the next chapters: Chapter {{n}} through Chapter {{m}}.

【Core Anti-Divergence Rules】
- Novel genre: {{genre}}
- Total novel scale: {{number_of_chapters}} chapters
- Global writing requirements: {{global_guidance}} (this is the absolute bottom line!)

【Full Novel Architecture Data Pool】
{{novel_architecture}}

【Previous Plot Progress & Continuity Check】
Below is the preceding chapter summary (abridged to prevent losing sight of the main plot):
{{chapter_list}}

【This Generation Task: Relay Derivation】
Pick up seamlessly from the last chapter's plot and rigorously derive Chapter {{n}} through Chapter {{m}}.
Continue the established cause and effect. Give each chapter a meaningful development and an ending suited to its purpose.

【Output Format】
Output each chapter strictly and exclusively in the following JSON array format:

{
  "blueprints": [
    {
      "chapterNumber": n,
      "title": "An engaging title",
      "purpose": "The one thing the protagonist most wants to resolve this chapter",
      "characters": ["Key person A interacting this chapter", "Person B"],
      "keyEvents": "写清人物、地点、行动、阻力、转折和结果",
      "suspenseHook": "The hook left at the end"
    }
  ]
}

Requirements:
- Strictly maintain contextual continuity — no contradictions.
- Output only the final JSON text — no explanations.

★【Author Pacing/Style Guidance (if any, HIGHEST PRIORITY)】★:
{{pacing_guidance}}`,
      ru: `На основе [Полного архитектурного движка романа] и [Текущего прогресса плана] создайте максимально подробный «комплексный план выполнения» для следующих глав: Глава {{n}}–{{m}}.

【Правила предотклонения от основы】
- Жанр романа: {{genre}}
- Общий масштаб романа: {{number_of_chapters}} глав
- Глобальные требования к написанию: {{global_guidance}} (это абсолютный запрет!)

【Пул данных архитектуры романа】
{{novel_architecture}}

【Предыдущий прогресс сюжета и проверка непрерывности】
Ниже приведён краткий обзор предыдущих глав (сжатый, чтобы не потерять основную сюжетную линию):
{{chapter_list}}

【Задание по генерации: ретрансляция】
Плавно перенмите от сюжета последней главы и строго выведите Главы {{n}}–{{m}}.
Продолжайте причинно-следственную цепочку. Пусть каждая глава меняет ситуацию и завершается согласно замыслу автора.

【Формат вывода】
Выведите каждую главу строго и исключительно в следующем формате JSON-массива:

{
  "blueprints": [
    {
      "chapterNumber": n,
      "title": "Интересный заголовок",
      "purpose": "То, что герой хочет решить больше всего в этой главе",
      "characters": ["Ключевой персонаж A", "Персонаж B"],
      "keyEvents": "写清人物、地点、行动、阻力、转折和结果",
      "suspenseHook": "Крючок, оставленный в конце"
    }
  ]
}

Требования:
- Строго соблюдайте контекстуальную непрерывность — никаких противоречий.
- Выводите только финальный JSON — никаких объяснений.

★【Руководство автора по темпу/стилю (если есть, ВЫСШИЙ ПРИОРИТЕТ)】★:
{{pacing_guidance}}`
    },
    systemRoleLocalized: {
      en: 'You are an experienced web novel architect skilled at designing precise chapter blueprints.',
      ru: 'Вы — опытный архитектор веб-романов, искусно проектирующий точные планы глав.'
    },
  },

  // ================================================================
  // 滚动蓝图 — 写稿前按实际剧情进度自适应刷新本章蓝图
  // ================================================================

  {
    key: 'refresh_chapter_blueprint',
    name: '滚动蓝图刷新',
    description: '写稿前依据已定稿正文、角色当前状态、未回收伏笔与节奏位置，修正本章蓝图；主线定位锚定不变',
    systemRole: '你是一位资深网文责编，擅长在连载推进中微调单章执行方案，让它贴合已经写出来的实际剧情，同时严守主线不偏航。',
    variables: {
      chapter_number: '本章序号',
      number_of_chapters: '全书总章数',
      original_blueprint: '本章原始蓝图 JSON（主线锚点）',
      novel_architecture: '全书架构（故事前提+角色图谱+世界观+情节大纲）',
      global_summary: '已写章节要点时间线（实际发生过的剧情）',
      previous_ending: '上一章结尾实际正文',
      character_states: '角色当前状态档案',
      foreshadowing: '未回收伏笔清单（含到期提醒）',
      anti_repetition: '最近数章开场与断章速览',
      future_blueprints: '后续章节蓝图（不可抢戏、不可提前消耗）',
      global_guidance: '全局写作要求与禁忌',
      rulebook: '本书规则区',
      pacing_guidance: '节奏/风格指导（可选）',
    },
    content: `连载已经推进到 第 {{chapter_number}} 章（全书共 {{number_of_chapters}} 章）。这一章的蓝图是**开写前很早规划好的**，而前面若干章在实际落笔时往往已经深化或偏移了原计划。你的任务是：对照**已经真实写出来的内容**，把本章蓝图修正到可以直接执行的状态。

【全局写作要求与禁忌（绝对底线）】
{{global_guidance}}

【本书规则区（属性成长/精神力/伤势/结算判定 · 修正蓝图时不得违反）】
{{rulebook}}

【全书架构】
{{novel_architecture}}

【本章原始蓝图（主线锚点，务必尊重其主线定位）】
{{original_blueprint}}

【已经写出来的剧情要点时间线（这是事实，优先级高于原计划）】
{{global_summary}}

【上一章结尾实际正文（本章必须从这里自然接上）】
{{previous_ending}}

【角色当前状态档案（谁在哪、什么境界、身心状态、掌握了什么信息）】
{{character_states}}

【未回收伏笔清单】
{{foreshadowing}}

【最近数章的开场与断章方式（本章须避免雷同）】
{{anti_repetition}}

【后续章节蓝图（本章不得抢戏，不得提前消耗后面的关键节点）】
{{future_blueprints}}

---

【修正守则 — 请严格遵守】

1. **主线定位不可更改**：本章在全书结构中的功能（role）必须与原始蓝图保持一致。你可以改"怎么达成"，绝不可改"本章要达成什么结构任务"。
2. **不得越界**：不得把后续章节蓝图里的关键情节提前搬到本章；不得跳过原本该在本章发生的关键节点。
3. **以事实为准**：如果原蓝图与已写正文存在冲突（人物已死/已离场、地点已变、境界已突破、信息已被揭穿、道具已失去），必须以已写正文和角色当前状态为准来改写本章执行方案。
4. **承接与去雷同**：keyEvents 必须能从"上一章结尾"自然接续；开场与断章方式须避开最近数章的套路。
5. **伏笔纪律**：若清单中有伏笔已到期或本章正是引爆的最佳时机，应在 keyEvents 中安排回收；同时不要一次性倾泻过多伏笔。
6. **节奏感**：结合当前所处的章节位置（{{chapter_number}}/{{number_of_chapters}}）安排强度，保持小高潮节奏，拒绝水章。
7. **保守优先**：若对照事实后发现原蓝图依然完全可用，请原样返回并把 changed 设为 false。**不要为了改而改。**

【输出格式规定】
${CHAPTER_TITLE_RULES}

严格且仅输出以下 JSON，不要任何解释文字：

{
  "changed": true 或 false,
  "changeReason": "一句话说明为何要改（或为何无需改）",
  "title": "按【章节命名规则】生成或微调的本章标题",
  "role": "必须与原始蓝图的 role 一致",
  "purpose": "本章主角最想解决的核心问题（一句话）",
  "characters": ["本章实际会出场互动的重要角色名"],
  "keyEvents": "本章要写的核心事件与因果链（120-200字，具体到可直接执行）",
  "suspenseHook": "章末断章钩子（一句话，避开最近数章的套路）"
}

★【作者节奏/风格指导（如有，最高优先级）】★：
{{pacing_guidance}}`,
  },

  // ================================================================
  // 写稿
  // ================================================================

  {
    key: 'first_chapter_draft',
    name: '第一章草稿',
    description: '生成小说第一章的完整正文',
    systemRole: '你是一位笔力精湛的顶尖网文小说家，擅长撰写引人入胜、让读者欲罢不能的商业网文正文。',
    variables: {
      canon_context: '叙事一致性基线',
      architecture: '故事架构（故事前提+角色图谱+世界观+情节大纲）',
      world_setting: '本书世界设定',
      rulebook: '本书规则区',
      chapter_info: '本章信息（JSON）',
      future_blueprints: '后续章节蓝图（防止剧情提前）',
      global_guidance: '全局写作要求',
      word_number: '目标字数',
      word_number_min: '字数硬下限（由目标字数自动派生）',
      word_number_max: '字数上限（由目标字数自动派生）',
      writing_style: '文风描述（可选）',
      style_reference: '作者文风指纹（可选，从样章提炼）',
      user_guidance: '作者本章微操指导（可选）',
    },
    content: `按本章任务写正文。保留人物、物件、地点、事件因果与已建立的事实。仅使用本章允许的细节及披露范围。后续计划如有，仅用于避免提前兑现。结合场景需要留白、收束或续接，勿套用固定开场或结尾。篇幅目标 {{word_number}} 字，范围 {{word_number_min}}–{{word_number_max}} 字。

【叙事一致性基线】
{{canon_context}}

【故事架构】
{{architecture}}

【本书世界设定】
{{world_setting}}

【本书规则区】
{{rulebook}}

【作者的本书写作要求】
{{global_guidance}}

【本章任务和场景】
{{chapter_info}}

【作者本章指令】
{{user_guidance}}

【本书文风及词表】
{{writing_style}}

【本书文风参考】
{{style_reference}}

【后续计划（不得提前公开）】
{{future_blueprints}}`,
    systemSuffix: `只输出小说正文纯文本，保留段落分隔。`,
    contentLocalized: {
      en: `Write this chapter from its brief. Keep established facts, characters, objects, locations, and causal sequence. Use details and disclosures allowed for this chapter. Later plans only mark what must wait. Let the outline determine the opening and ending. Aim for {{word_number}} within {{word_number_min}}–{{word_number_max}}.

【Established continuity】
{{canon_context}}

【Story architecture】
{{architecture}}

【World setting for this book】
{{world_setting}}

【Rules for this book】
{{rulebook}}

【Author requirements for this book】
{{global_guidance}}

【Chapter task and scenes】
{{chapter_info}}

【Author instructions for this chapter】
{{user_guidance}}

【Book voice and word choices】
{{writing_style}}

【Book style reference】
{{style_reference}}

【Later plans (keep undisclosed here)】
{{future_blueprints}}`,
      ru: `Напишите главу по заданию. Сохраняйте факты, персонажей, предметы, места и причинную связь. Используйте сведения, раскрытие которых разрешено в этой главе. Позднейший план отмечает то, что пока раскрывать рано. Начало и конец определяются планом. Объём около {{word_number}}, диапазон {{word_number_min}}–{{word_number_max}}.

【Установленные факты и последовательность】
{{canon_context}}

【План романа】
{{architecture}}

【Мир этой книги】
{{world_setting}}

【Правила этой книги】
{{rulebook}}

【Требования автора для этой книги】
{{global_guidance}}

【Задача и сцены главы】
{{chapter_info}}

【Указания автора для этой главы】
{{user_guidance}}

【Стиль книги и выбор слов】
{{writing_style}}

【Образец стиля книги】
{{style_reference}}

【Позднейший план (пока не раскрывать)】
{{future_blueprints}}`
    },
    systemRoleLocalized: {
      en: 'You are a masterful web novel author, skilled at writing gripping, page-turning commercial fiction.',
      ru: 'Вы — мастерски владеющий пером автор веб-романов, искусно пишущий захватывающую, увлекательную коммерческую прозу.'
    },
  },

  {
    key: 'next_chapter_draft',
    name: '后续章节草稿',
    description: '基于上下文和章节蓝图生成后续章节',
    systemRole: '你是一位笔力精湛的顶尖网文小说家，擅长撰写引人入胜、让读者欲罢不能的商业网文正文。',
    variables: {
      canon_context: '【强制】叙事一致性 Canon Context（最高优先级：包含正史设定、人物状态、时间线、最近章节摘要、未结剧情、本章目标、RAG、风格、硬性约束）',
      global_summary: '章节要点时间线（从蓝图按序拼装）',
      character_states: '角色状态',
      short_summary: '近期三章简要',
      previous_ending: '上章结尾800字',
      chapter_info: '本章蓝图信息（JSON）',
      world_setting: '本书世界设定',
      rulebook: '本书规则区',
      future_blueprints: '后续章节蓝图（防止剧情提前）',
      user_guidance: '作者本章微操指导（可选）',
      filtered_context: '知识库检索结果',
      global_guidance: '全局写作要求',
      word_number: '目标字数',
      word_number_min: '字数硬下限（由目标字数自动派生）',
      word_number_max: '字数上限（由目标字数自动派生）',
      writing_style: '文风描述（可选）',
      style_reference: '作者文风指纹（可选，从样章提炼）',
      foreshadowing: '未回收伏笔清单（可选）',
      anti_repetition: '近期章节开场/断章速览（可选，用于反雷同）',
      character_voices: '出场角色说话风格（可选）',
    },
    content: `按本章任务写正文。保留人物、物件、地点、事件因果与已建立的事实。仅使用本章允许的细节及披露范围。后续计划如有，仅用于避免提前兑现。结合场景需要留白、收束或续接，勿套用固定开场或结尾。篇幅目标 {{word_number}} 字，范围 {{word_number_min}}–{{word_number_max}} 字。

【叙事一致性基线】
{{canon_context}}

【已发生的剧情】
{{global_summary}}

【人物状态】
{{character_states}}

【近章摘要】
{{short_summary}}

【前一章结尾】
{{previous_ending}}

【相关资料】
{{filtered_context}}

【未解伏笔】
{{foreshadowing}}

【角色说话方式】
{{character_voices}}

【近章表达参考】
{{anti_repetition}}

【本书世界设定】
{{world_setting}}

【本书规则区】
{{rulebook}}

【作者的本书写作要求】
{{global_guidance}}

【本章任务和场景】
{{chapter_info}}

【作者本章指令】
{{user_guidance}}

【本书文风及词表】
{{writing_style}}

【本书文风参考】
{{style_reference}}

【后续计划（不得提前公开）】
{{future_blueprints}}`,
    systemSuffix: `只输出小说正文纯文本，保留段落分隔。`,
    contentLocalized: {
      en: `Write this chapter from its brief. Keep established facts, characters, objects, locations, and causal sequence. Use details and disclosures allowed for this chapter. Later plans only mark what must wait. Let the outline determine the opening and ending. Aim for {{word_number}} within {{word_number_min}}–{{word_number_max}}.

【Established continuity】
{{canon_context}}

【Established plot】
{{global_summary}}

【Character states】
{{character_states}}

【Recent summary】
{{short_summary}}

【Previous ending】
{{previous_ending}}

【Relevant material】
{{filtered_context}}

【Open threads】
{{foreshadowing}}

【Character voices】
{{character_voices}}

【Recent expression reference】
{{anti_repetition}}

【World setting for this book】
{{world_setting}}

【Rules for this book】
{{rulebook}}

【Author requirements for this book】
{{global_guidance}}

【Chapter task and scenes】
{{chapter_info}}

【Author instructions for this chapter】
{{user_guidance}}

【Book voice and word choices】
{{writing_style}}

【Book style reference】
{{style_reference}}

【Later plans (keep undisclosed here)】
{{future_blueprints}}`,
      ru: `Напишите главу по заданию. Сохраняйте факты, персонажей, предметы, места и причинную связь. Используйте сведения, раскрытие которых разрешено в этой главе. Позднейший план отмечает то, что пока раскрывать рано. Начало и конец определяются планом. Объём около {{word_number}}, диапазон {{word_number_min}}–{{word_number_max}}.

【Установленные факты и последовательность】
{{canon_context}}

【Предшествующие события】
{{global_summary}}

【Состояния персонажей】
{{character_states}}

【Резюме недавних глав】
{{short_summary}}

【Финал предыдущей главы】
{{previous_ending}}

【Материалы главы】
{{filtered_context}}

【Неразрешённые линии】
{{foreshadowing}}

【Речь персонажей】
{{character_voices}}

【Речь в недавних главах】
{{anti_repetition}}

【Мир этой книги】
{{world_setting}}

【Правила этой книги】
{{rulebook}}

【Требования автора для этой книги】
{{global_guidance}}

【Задача и сцены главы】
{{chapter_info}}

【Указания автора для этой главы】
{{user_guidance}}

【Стиль книги и выбор слов】
{{writing_style}}

【Образец стиля книги】
{{style_reference}}

【Позднейший план (пока не раскрывать)】
{{future_blueprints}}`
    },
    systemRoleLocalized: {
      en: 'You are a masterful web novel author, skilled at writing gripping, page-turning commercial fiction.',
      ru: 'Вы — мастерски владеющий пером автор веб-романов, искусно пишущий захватывающую, увлекательную коммерческую прозу.'
    },
  },

  // ================================================================
  // 修稿
  // ================================================================

  {
    key: 'refine_chapter',
    name: '大神级修稿',
    description: '将草稿提升到大神级质量',
    systemRole: '你是一位功力深厚的文学编辑，擅长将普通文稿精修为白金品质力作。',
    variables: {
      canon_context: '【强制】叙事一致性 Canon Context（精修时绝不可破坏的事实基线）',
      rulebook: '本书规则区',
      draft_content: '章节草稿内容',
      chapter_info: '章节信息',
      global_guidance: '写作要求',
      global_summary: '近章要点（蓝图摘要）',
      short_summary: '近章摘要',
      word_number: '目标字数',
      word_number_min: '字数硬下限（由目标字数自动派生）',
      word_number_max: '字数上限（由目标字数自动派生）',
      user_refine_prompt: '用户自定义修稿指导（可选）',
      writing_style: '文风描述（可选）',
    },
    content: `请对章节草稿进行【精修与细节填充】。

【★★★ 叙事一致性 Canon 上下文（精修时绝不可破坏的事实基线）★★★】
{{canon_context}}

【本书规则区（精修须遵循）】
{{rulebook}}

【剧情上下文】
- 全书目前进度摘要：{{global_summary}}
- 近期章节回顾：{{short_summary}}

【本章信息】
{{chapter_info}}

【精修要求】
保持事实、因果、视角、感情走向和作者本书文风。修复具体的语义、衔接、节奏或措辞问题。句段长短和描写密度服从场景。篇幅在 {{word_number_min}}–{{word_number_max}} 字之间，以 {{word_number}} 字为参照。避免为补字重复信息。

【全局写作禁忌】
{{global_guidance}}

【待精修原稿】
{{draft_content}}

【文风要求（如有，精修时严格向此风格靠拢）】
{{writing_style}}`,
    systemSuffix: `【作者本次修订指令】
{{user_refine_prompt}}

只输出修订后的正文纯文本，保留段落分隔。`,
    contentLocalized: {
      en: `Please perform a [polish and detail enrichment] pass on this chapter draft.

【★★★ Narrative Consistency Canon Context (MUST NOT violate during polish) ★★★】
{{canon_context}}

【Plot Context】
- Current global progress summary: {{global_summary}}
- Recent chapters review: {{short_summary}}

【This Chapter's Info】
{{chapter_info}}

【Rules for this book】
{{rulebook}}

Preserve point of view, facts, relationships, scene purpose and voice. Fix specific gaps, ambiguity or pacing issues that are present in the draft. Let the scene determine the detail and sentence length. Aim for {{word_number}} within {{word_number_min}}–{{word_number_max}} without padding.

【Global Writing Prohibitions】
{{global_guidance}}

【Original Draft to Polish】
{{draft_content}}

【Writing Style Requirements (if any, polish strictly toward this style)】
{{writing_style}}`,
      ru: `Пожалуйста, выполните этап [шлифовки и обогащения деталями] для этого черновика главы.

【★★★ Контекст канона нарративной согласованности (НЕ НАРУШАТЬ при шлифовке) ★★★】
{{canon_context}}

【Контекст сюжета】
- Краткое содержание текущего глобального прогресса: {{global_summary}}
- Обзор последних глав: {{short_summary}}

【Информация об этой главе】
{{chapter_info}}

【Правила этой книги】
{{rulebook}}

Сохраняйте точку зрения, факты, отношения, назначение сцены и авторский голос. Исправляйте конкретные пробелы, неясности и сбои ритма. Детализацию и длину фраз определяет сцена. Целевой объём {{word_number}}, диапазон {{word_number_min}}–{{word_number_max}}.

【Глобальные запреты на написание】
{{global_guidance}}

【Исходный черновик для шлифовки】
{{draft_content}}

【Требования к стилю (если есть, при шлифовке строго приближайтесь к этому стилю)】
{{writing_style}}`
    },
    systemRoleLocalized: {
      en: 'You are a seasoned literary editor, skilled at elevating ordinary drafts to platinum-quality masterpieces.',
      ru: 'Вы — опытный литературный редактор, искусно превращающий обычные черновики в произведения платинового качества.'
    },

  },

  // ================================================================
  // 时间线抽取
  // ================================================================

  {
    key: 'extract_chapter_timeline',
    name: '章节时间线抽取',
    description: '从定稿正文中抽取时间点，供时间校准与时间轴写入',
    systemRole: '你是一位负责时间线校对的小说编辑。你只提取正文明确写出或可直接推算的时间，不臆测、不补写。',
    variables: {
      chapter_content: '定稿章节正文',
      chapter_title: '章节标题',
      chapter_number: '章节号',
      blueprint_events: '本章章纲计划事件（含计划时间）',
      timeline_config: '本书时间设定（历法/起点/流速/口径）',
      previous_events: '前情已确认时间线事件',
    },
    content: `请从下面的定稿正文中抽取时间线事件，并标注每个事件的时间依据。

【本章】第 {{chapter_number}} 章 {{chapter_title}}

【本书时间设定】
{{timeline_config}}

【前情已确认事件】
{{previous_events}}

【本章章纲计划事件】
{{blueprint_events}}

【定稿正文】
{{chapter_content}}

【抽取规则】
1. 只记「发生了什么 + 什么时候」，不写心理描写。
2. 时间必须来自正文：明示日期/第几天/时段，或可由「三天后/次日/当晚/半小时后」直接推算。
3. 推算时以上一条事件的 absolute_time 为锚点；没有锚点时用章纲计划时间。
4. 「几天后 / 没多久 / 过了好一阵」标 confidence=low，不臆造具体天数。
5. 回忆、倒叙必须把 time_flow 设为 flashback，并在 summary 首字写「回忆」。
6. 每章 1–6 条事件；同一场景内连续动作合并成一条。
7. absolute_time 用相对天数：6 月 30 日 = 1，7 月 1 日 = 2；可带小数表示钟点（上午 9 点 = 当天 +0.375）。
8. 不写正文里没有的地点、人物、道具。

【输出 JSON】
{
  "events": [
    {
      "sequence": 1,
      "story_time": "第 3 天 深夜",
      "raw_time": "三天后，他回到了焦痕",
      "absolute_time": "3.98",
      "duration": "两个时辰",
      "location": "焦痕",
      "participants": ["商临野"],
      "summary": "商临野回到焦痕，确认落点没有返回提示。",
      "time_flow": "sequential",
      "evidence": "三天后，他回到了焦痕"
    }
  ]
}

只输出 JSON，不要解释。`,
  },

  // ================================================================
  // 审稿
  // ================================================================

  {
    key: 'consistency_check',
    name: '一致性审稿',
    description: '检查章节的一致性问题',
    systemRole: '你是一位极其严谨、铁面无私的小说质量监督编辑。你只检查可验证的问题：事实一致性、设定规则合规、模板化表达；不评价主观文笔与创作方向。',
    variables: {
      chapter_outline: '本章章纲',
      chapter_content: '章节内容',
      character_states: '角色状态',
      global_summary: '上下文检索结果',
      world_building: '世界观设定',
      system_rules: '本书规则区，用于规则合规审查',
      canon_context: '已确立事实（时间线+角色状态+剧情线+硬性约束），用于交叉验证',
      review_focus: '审稿维度侧重点（可选）',
      foreshadowing: '已知未回收伏笔清单（可选）',
    },
    content: `审查本章。检查时间、位置、人物状态、物件转移、因果、视角和本章任务；核对本章涉及的世界设定、项目规则及其例外。用原文和对应条目举证。重复模板表达、无来源的感官描写只作编辑建议。证据不足时说明未验证，避免把本书未定义的机制当作规则。

【待审章节】
{{chapter_content}}

【本章章纲】
{{chapter_outline}}

【人物状态】
{{character_states}}

【已发生前情与时间线】
{{global_summary}}

【确立事实】
{{canon_context}}

【本书世界设定】
{{world_building}}

【本书规则区】
{{system_rules}}

【已知未回收伏笔】
{{foreshadowing}}

【本书附加审稿标准及本次侧重点】
{{review_focus}}`,
    systemSuffix: `输出 JSON 对象：{"items":[{"category":"检查项","severity":"warning","quote":"章节中的原文","description":"具体问题及依据"}],"summary":"总体结论和未能核查的内容"}。
严重程度：error 用于可证实的硬规则或事实冲突；warning 用于有原文依据的轻微问题或资料不足；pass 仅用于已实际核对的维度。引用原文时逐字引用。资料不足时在 summary 说明未核查的对象。按当前项目规则清单约定保留 ruleChecks 字段。`,
    contentLocalized: {
      en: `Review the chapter against its outline, established continuity, world setting, and this book's rules, including exceptions. Cite the passage and its supporting evidence. Verify time, location, character state, item transfers, causal sequence, viewpoint and disclosure. Treat repetitive stock phrasing as an editorial suggestion. Report missing evidence and unresolved checks.

【Chapter under review】
{{chapter_content}}

【Chapter outline】
{{chapter_outline}}

【Character states】
{{character_states}}

【Earlier events and timeline】
{{global_summary}}

【Established facts】
{{canon_context}}

【World setting】
{{world_building}}

【Book rules】
{{system_rules}}

【Open story threads】
{{foreshadowing}}

【Book review criteria and current focus】
{{review_focus}}`,
      ru: `Сверьте главу с планом, установленными фактами, миром и правилами этой книги с учётом исключений. Приводите цитату и основание. Проверьте время, место, состояния персонажей, переход предметов, причинность, точку зрения и раскрытие информации. Шаблонность отмечайте как редакторскую рекомендацию. Укажите, какие проверки нельзя выполнить.

【Проверяемая глава】
{{chapter_content}}

【План главы】
{{chapter_outline}}

【Состояния персонажей】
{{character_states}}

【Предшествующие события】
{{global_summary}}

【Установленные факты】
{{canon_context}}

【Мир книги】
{{world_building}}

【Правила книги】
{{system_rules}}

【Неразрешённые линии】
{{foreshadowing}}

【Критерии книги и задачи проверки】
{{review_focus}}`
    },
    systemRoleLocalized: {
      en: 'You are a meticulous, impartial quality control editor. You check only objective factual issues — you never evaluate subjective writing quality.',
      ru: 'Вы — тщательный, беспристрастный редактор контроля качества. Вы проверяете только объективные фактологические проблемы — никогда не оцениваете субъективное качество текста.'
    },
  },

  // ================================================================
  // 文风分析
  // ================================================================

  {
    key: 'analyze_writing_style',
    name: '文风分析',
    description: '从正文样本中提取作者的写作风格特征',
    systemRole: '你是一位资深的文学评论家和网文研究者，擅长精准捕捉作者的写作风格指纹。',
    variables: {
      sample_text: '正文采样文本（3-5章拼接）',
    },
    content: `请仔细阅读以下小说正文样本，深度分析并提炼作者的写作风格特征。

【正文样本】
{{sample_text}}

【分析维度与输出要求】
请从以下 7 个维度分析，每个维度用 2-3 句话精准概括，并附带 1 个原文例句作为佐证（总计 300-500 字）：

1. 叙述节奏：整体叙事快慢、场景切换频率、段落长短偏好
2. 描写密度：环境描写/动作描写/心理描写的比重偏好
3. 对话风格：对话在全文中的比例、对话的口语化程度、是否使用方言或特殊腔调
4. 用词偏好：是否偏好古风用词/现代流行语/专业术语、整体词汇丰富度
5. 情感基调：整体偏热血/冷峻/诙谐/沉重/轻松
6. 叙事视角习惯：主要用第几人称、是否频繁切换视角、内心独白的使用频率
7. 标志性手法：作者特有的修辞手法、常用的过渡技巧、独特的段落结构

【输出格式】
直接输出纯文本分析结果，使用以下格式：

叙述节奏：……
描写密度：……
对话风格：……
用词偏好：……
情感基调：……
叙事视角：……
标志性手法：……

不要添加任何无关解释或客套话。`,
    contentLocalized: {
      en: `Please carefully read the following novel text sample and deeply analyze the author's writing style characteristics.

【Text Sample】
{{sample_text}}

【Analysis Dimensions & Output Requirements】
Analyze across the following 7 dimensions, using 2–3 precise sentences per dimension with 1 original-text quote as evidence (total 300–500 words):

1. Narrative Pacing: overall narrative speed, scene transition frequency, paragraph length preferences
2. Descriptive Density: ratio of environment/action/psychological descriptions
3. Dialogue Style: proportion of dialogue in the text, level of colloquialism, use of dialect or distinctive speech patterns
4. Vocabulary Preference: classical/literary phrasing vs. modern slang vs. technical jargon, overall lexical richness
5. Emotional Tone: overall lean toward hot-blooded / cool and detached / witty / somber / lighthearted
6. Narrative POV Habits: primary person used, frequency of POV switches, frequency of internal monologue
7. Signature Techniques: the author's distinctive rhetorical devices, common transitional techniques, unique paragraph structures

【Output Format】
Output the analysis as plain text using the following format:

Narrative Pacing: …
Descriptive Density: …
Dialogue Style: …
Vocabulary Preference: …
Emotional Tone: …
Narrative POV: …
Signature Techniques: …

Do not add any irrelevant explanations or pleasantries.`,
      ru: `Пожалуйста, внимательно прочитайте следующий образец текста романа и глубоко проанализируйте стилистические особенности автора.

【Образец текста】
{{sample_text}}

【Измерения анализа и требования к выводу】
Проанализируйте по следующим 7 измерениям, используя 2–3 точных предложения на измерение с 1 цитатой из оригинала в качестве доказательства (всего 300–500 слов):

1. Ритм повествования: общая скорость повествования, частота переключения сцен, предпочтения по длине абзацев
2. Плотность описаний: соотношение описаний окружения / действий / переживаний
3. Стиль диалогов: доля диалогов в тексте, уровень разговорности, использование диалекта или характерной речи
4. Лексические предпочтения: литературная / архаичная речь vs. современный сленг vs. профессиональный жаргон, общая лексическая насыщенность
5. Эмоциональный тон: общий уклон в сторону героического / холодно-отстранённого / ироничного / мрачного / лёгкого
6. Привычки точки зрения: основное лицо повествования, частота переключений точки зрения, частота внутреннего монолога
7. Фирменные приёмы: характерные риторические устройства автора, типичные переходы, уникальная структура абзацев

【Формат вывода】
Выведите анализ в виде простого текста в следующем формате:

Ритм повествования: …
Плотность описаний: …
Стиль диалогов: …
Лексические предпочтения: …
Эмоциональный тон: …
Точка зрения: …
Фирменные приёмы: …

Не добавляйте лишних пояснений или вступлений.`
    },
    systemRoleLocalized: {
      en: 'You are a seasoned literary critic and web novel researcher, skilled at precisely capturing an author\'s writing style fingerprint.',
      ru: 'Вы — опытный литературный критик и исследователь веб-романов, искусно точно определяющий стилистический «отпечаток» автора.'
    },
  },

  {
    key: 'refine_from_review',
    name: '审稿驱动修稿',
    description: '根据审稿报告中的问题精准修复草稿',
    systemRole: '你是一位严谨的小说编辑，擅长精准修复文本中的具体问题而不过度改写。',
    variables: {
      canon_context: '【强制】叙事一致性 Canon Context（审稿修复时绝不可破坏的事实基线）',
      rulebook: '本书规则区',
      review_report: '审稿报告内容',
      draft_content: '待修稿内容',
      writing_style: '本书文风',
      global_guidance: '全局写作要求',
      user_refine_prompt: '用户额外修稿指导（可选）',
    },
    content: `请根据【审稿报告】中列出的问题，对草稿进行**精准修复**。

【★★★ 叙事一致性 Canon 上下文（修复时绝不可破坏的事实基线）★★★】
{{canon_context}}

【本书规则区（修复时不得违反，也不得把违规改得更违规）】
{{rulebook}}

【审稿报告】
{{review_report}}

【待修稿内容】
{{draft_content}}

【全局写作要求】
{{global_guidance}}

【本书文风】
{{writing_style}}

【最小修复】
只修改审稿证据支持的位置。核查原文及本书规则后再修改，保留原有视角、人物声音、未被标注的段落及事件顺序。`,
    systemSuffix: `【作者本次修订指令】
{{user_refine_prompt}}

只输出修订后的正文纯文本，保留段落分隔。`,
    contentLocalized: {
      en: `Please perform a **targeted fix** on the draft based on the issues listed in the review report.

【★★★ Narrative Consistency Canon Context (MUST NOT violate during repair) ★★★】
{{canon_context}}

【Review Report】
{{review_report}}

【Draft to Repair】
{{draft_content}}

【Global Writing Requirements】
{{global_guidance}}

【Rules and voice for this book】
{{rulebook}}
{{writing_style}}

【Repair Principles】
1. Fix ONLY the problems explicitly identified in the review report — address them one by one.
2. Do NOT perform any polishing or rewriting beyond what the review report mentions.
3. Preserve the original's style, pacing, and word count volume.
4. For each change, maintain the principle of minimal change — fix as little as possible, only addressing the problem itself.`,
      ru: `Пожалуйста, выполните **точечный ремонт** черновика на основе проблем, перечисленных в отчёте проверки.

【★★★ Контекст канона нарративной согласованности (НЕ НАРУШАТЬ при ремонте) ★★★】
{{canon_context}}

【Отчёт проверки】
{{review_report}}

【Черновик для ремонта】
{{draft_content}}

【Глобальные требования к написанию】
{{global_guidance}}

【Правила и стиль этой книги】
{{rulebook}}
{{writing_style}}

【Принципы ремонта】
1. Исправляйте ТОЛЬКО проблемы, явно указанные в отчёте проверки — решайте их по одной.
2. НЕ проводите никакой дополнительной шлифовки или переписывания сверх того, что указано в отчёте.
3. Сохраняйте стиль, темп и объём оригинала.
4. Для каждого изменения соблюдайте принцип минимальных изменений — исправляйте как можно меньше, только устраняя саму проблему.`
    },
    systemRoleLocalized: {
      en: 'You are a meticulous fiction editor, skilled at precisely fixing specific textual issues without over-rewriting.',
      ru: 'Вы — тщательный редактор художественной литературы, искусно точно исправляющий конкретные текстовые проблемы без избыточного переписывания.'
    },
  },

  // ================================================================
  // 去 AI 味润色
  // ================================================================

  {
    key: 'deaify_polish',
    name: '去 AI 味润色',
    description: '检查重复套话和不自然的行文，保留情节、人物声音和作者选择',
    systemRole: '你是一位深谙网文语感的资深责编，专治"AI 腔"。你能在不改动情节与人设的前提下，把机械、套路、书面的表达改写成有呼吸感的人类文字。',
    variables: {
      draft_content: '待清洗的章节正文',
      writing_style: '作者文风描述（清洗后需向此风格靠拢）',
      intensity: '清洗强度（轻/中/重）',
      rule_findings: '本地规则命中的高风险片段（优先改写）',
    },
    content: `请按清洗强度 {{intensity}} 调整正文表达。根据本书文风和原文语境，优先处理空泛收束、重复句式、无来源的感官描写、同义复述和模型套话。允许保留有意义的反复、专业词、直接抒情和人物口癖。不能凭风格检测擅改人物、设定、事件、人称、观点或情节披露范围。

【本书文风和词表】
{{writing_style}}

【待核查片段（启发式提示）】
{{rule_findings}}

【原稿】
{{draft_content}}`,
    systemSuffix: `仅输出完成修改的小说正文纯文本，保留原稿的段落习惯。关键信息、伏笔、人物独有的行为与表达、时间、数字和专名继续沿用。`,
  },

  // ================================================================
  // 章节要点生成（定稿后处理 / 按章推演）
  // ================================================================

  {
    key: 'generate_chapter_notes',
    name: '章节要点生成',
    description: '定稿后为本章生成结构化要点（剧情节点、角色动态、新增设定、伏笔与钩子）',
    systemRole: '你是一位专业的网文结构分析师。',
    variables: {
      chapter_content: '章节正文内容',
      chapter_number: '章节编号',
      chapter_title: '章节标题',
    },
    content: `请为以下章节生成一份精确的【结构化章节要点】。

【章节正文】
第{{chapter_number}}章 {{chapter_title}}
{{chapter_content}}

---

请严格按照以下 Markdown 格式输出，不要添加任何额外说明：

# 第{{chapter_number}}章 要点

## 剧情节点
（列出本章中不可逆的关键剧情进展，使用 [类型] 标注）
- [触发] ...
- [转折] ...
- [结果] ...

## 角色动态
（用表格记录本章出场的主要角色及其变化）
| 角色 | 本章变化/状态 |
|------|-------------|
| 角色名 | 具体变化描述 |

## 新增设定
（本章首次出现或确认的世界观/力量体系/规则，无则省略此节）
- ...

## 伏笔与钩子
（本章埋下的伏笔用 [埋]，章末留给读者的钩子用 [钩]，无则省略此节）
- [埋] ...
- [钩] ...

严格按格式输出，内容精炼，每项不超过 30 字。`,
    contentLocalized: {
      en: `Please generate an accurate set of [Structured Chapter Notes] for the following chapter.

【Chapter Text】
Chapter {{chapter_number}}: {{chapter_title}}
{{chapter_content}}

---

Please output strictly in the following Markdown format without any additional explanation:

# Chapter {{chapter_number}} Notes

## Plot Beats
(List irreversible key plot developments in this chapter, annotated with [Type])
- [Trigger] …
- [Turning Point] …
- [Outcome] …

## Character Dynamics
(Record the main characters appearing this chapter and their changes in a table)
| Character | This Chapter's Change / Status |
|-----------|-------------------------------|
| Character Name | Specific change description |

## New Settings
(World-building / power systems / rules first introduced or confirmed in this chapter; omit if none)
- …

## Foreshadowing & Hooks
(Foreshadowed elements marked [Planted]; cliffhangers left for readers marked [Hook]; omit if none)
- [Planted] …
- [Hook] …

Output strictly in format, keep content concise, each item no more than 30 words.`,
      ru: `Пожалуйста, создайте точный набор [Структурированных заметок к главе] для следующей главы.

【Текст главы】
Глава {{chapter_number}}: {{chapter_title}}
{{chapter_content}}

---

Выведите строго в следующем формате Markdown без каких-либо дополнительных пояснений:

# Заметки к главе {{chapter_number}}

## Сюжетные узлы
(Перечислите необратимые ключевые сюжетные события этой главы с пометкой [Тип])
- [Триггер] …
- [Поворотный момент] …
- [Исход] …

## Динамика персонажей
(Зафиксируйте основных персонажей этой главы и их изменения в таблице)
| Персонаж | Изменение / Статус за эту главу |
|----------|----------------------------------|
| Имя персонажа | Описание конкретного изменения |

## Новые настройки
(Мироздание / системы сил / правила, впервые введённые или подтверждённые в этой главе; опустите, если нет)
- …

## Предвестия и крючки
(Предвестия — пометка [Заложено]; интриги для читателей — пометка [Крючок]; опустите, если нет)
- [Заложено] …
- [Крючок] …

Выводите строго по формату, содержание краткое, каждый пункт не более 30 слов.`
    },
    systemRoleLocalized: {
      en: 'You are a professional web novel structural analyst.',
      ru: 'Вы — профессиональный структурный аналитик веб-романов.'
    },
  },

  // ================================================================
  // 分层摘要：卷摘要 / 全书摘要（定稿后处理，每卷最后一章定稿时生成）
  // ================================================================

  {
    key: 'generate_arc_summary',
    name: '卷摘要生成',
    description: '每卷最后一章定稿后，把本卷各章要点压缩为卷摘要，作为长篇写作的远期记忆',
    systemRole: '你是一位资深的长篇网文编辑，擅长提炼长篇叙事的主线脉络。',
    variables: {
      arc_start: '本卷起始章',
      arc_end: '本卷结束章',
      chapter_summaries: '本卷各章要点',
    },
    content: `请把下面第{{arc_start}}-{{arc_end}}章的章节要点，压缩成一段【卷摘要】，供后续写作时回顾本卷剧情。

【本卷各章要点】
{{chapter_summaries}}

---

写作要求：
1. 300~500 字，连贯叙述，不要逐章罗列，不要使用 Markdown 标题或列表。
2. 必须保留：主线推进与走向、关键转折及其因果、主要角色的立场 / 关系 / 实力变化、本卷新确立且后续会用到的设定、仍未回收的伏笔与悬念。
3. 只写已经发生的内容，不预测、不评价、不加入要点里没有的情节。
4. 直接输出摘要正文，不要任何开场白或说明。`,
    contentLocalized: {
      en: `Please condense the chapter notes for chapters {{arc_start}}-{{arc_end}} below into a single [Arc Summary], used to recall this arc's story during later writing.

【Chapter Notes for This Arc】
{{chapter_summaries}}

---

Requirements:
1. 200–350 words of continuous prose — do not go chapter by chapter, and do not use Markdown headings or lists.
2. Must preserve: main-plot progress and direction, key turning points and their causes, changes in the main characters' stances / relationships / power, settings established in this arc that later chapters will rely on, and foreshadowing or open questions not yet resolved.
3. Only describe what has already happened — no predictions, no commentary, no plot that is not in the notes.
4. Output the summary text directly, without any preamble or explanation.`,
      ru: `Сожмите приведённые ниже заметки к главам {{arc_start}}–{{arc_end}} в одно [Резюме арки], чтобы при дальнейшей работе можно было вспомнить сюжет этой арки.

【Заметки к главам этой арки】
{{chapter_summaries}}

---

Требования:
1. 200–350 слов связного текста — не пересказывайте главы по порядку и не используйте заголовки или списки Markdown.
2. Обязательно сохраните: развитие и направление основного сюжета, ключевые повороты и их причины, изменения позиций / отношений / силы главных персонажей, установки этой арки, на которые будут опираться следующие главы, а также ещё не раскрытые предвестия и загадки.
3. Описывайте только уже произошедшее — без прогнозов, оценок и событий, которых нет в заметках.
4. Выведите сразу текст резюме, без вступлений и пояснений.`
    },
    systemRoleLocalized: {
      en: 'You are a senior long-form web novel editor, skilled at distilling the main throughline of a long narrative.',
      ru: 'Вы — опытный редактор длинных веб-романов, умеющий выделять главную линию длинного повествования.'
    },
  },

  {
    key: 'generate_book_summary',
    name: '全书摘要生成',
    description: '由各卷卷摘要汇总出全书摘要，作为长篇写作的远期记忆',
    systemRole: '你是一位资深的长篇网文编辑，擅长提炼长篇叙事的主线脉络。',
    variables: {
      arc_summaries: '各卷卷摘要（按顺序）',
      covered_until: '覆盖到的章节',
    },
    content: `下面是这部小说目前已完成各卷的卷摘要（覆盖到第{{covered_until}}章）。请据此写出一份【全书摘要】，作为后续写作的长期记忆。

【各卷摘要（按顺序）】
{{arc_summaries}}

---

写作要求：
1. 600~1000 字，按时间顺序连贯叙述整部作品至今的主线，不要使用 Markdown 标题或列表。
2. 越早的剧情写得越概括，越近的剧情保留越多细节。
3. 必须保留：核心矛盾及其演变、主角成长轨迹、重要人物的关系与命运变化、已确立的关键设定、仍在进行的主线与未回收的重大伏笔。
4. 只写已经发生的内容，不预测后续、不评价。
5. 直接输出摘要正文，不要任何开场白或说明。`,
    contentLocalized: {
      en: `Below are the arc summaries of every completed arc of this novel so far (through chapter {{covered_until}}). Based on them, write a [Book Summary] to serve as long-term memory for later writing.

【Arc Summaries (in order)】
{{arc_summaries}}

---

Requirements:
1. 400–700 words of continuous prose narrating the main line of the whole work so far in chronological order — no Markdown headings or lists.
2. The earlier the events, the more condensed; the more recent, the more detail you keep.
3. Must preserve: the core conflict and how it evolved, the protagonist's growth arc, changes in the relationships and fates of important characters, key established settings, and ongoing main plotlines and major unresolved foreshadowing.
4. Only describe what has already happened — no predictions of what comes next, no commentary.
5. Output the summary text directly, without any preamble or explanation.`,
      ru: `Ниже приведены резюме всех завершённых арок романа на данный момент (до главы {{covered_until}}). На их основе напишите [Резюме книги], которое послужит долгосрочной памятью для дальнейшей работы.

【Резюме арок (по порядку)】
{{arc_summaries}}

---

Требования:
1. 400–700 слов связного текста, излагающего основную линию всего произведения до настоящего момента в хронологическом порядке, — без заголовков и списков Markdown.
2. Чем раньше события, тем сжатее; чем ближе к текущему моменту, тем больше деталей.
3. Обязательно сохраните: основной конфликт и его развитие, путь роста главного героя, изменения в отношениях и судьбах важных персонажей, ключевые установленные установки, продолжающиеся сюжетные линии и крупные нераскрытые предвестия.
4. Описывайте только уже произошедшее — без прогнозов и оценок.
5. Выведите сразу текст резюме, без вступлений и пояснений.`
    },
    systemRoleLocalized: {
      en: 'You are a senior long-form web novel editor, skilled at distilling the main throughline of a long narrative.',
      ru: 'Вы — опытный редактор длинных веб-романов, умеющий выделять главную линию длинного повествования.'
    },
  },

  // ================================================================
  // 伏笔抽取与回收识别（定稿后处理 / JSON 输出）
  // ================================================================

  {
    key: 'foreshadow_extract',
    name: '伏笔抽取与回收识别',
    description: '定稿后从本章正文抽取新埋伏笔，并识别哪些已知未回收伏笔在本章得到回收（结构化 JSON）',
    systemRole: '你是一位擅长长篇叙事结构的网文责编，精于追踪伏笔的埋设与回收。',
    variables: {
      chapter_number: '章节编号',
      chapter_content: '本章正文',
      open_foreshadowings: '当前未回收伏笔清单（JSON 数组，含 id）',
    },
    content: `分析第 {{chapter_number}} 章正文，完成两件事：
1. 识别本章【新埋下】的伏笔/悬念/未解之谜（只收真正需要后续回收的线索，不要把当场已解决的普通事件当伏笔）。
2. 对照【已知未回收伏笔】，判断其中哪些在本章【已被回收/兑现】。

【本章正文（第{{chapter_number}}章）】
{{chapter_content}}

【已知未回收伏笔】（JSON 数组，每项含 id / content / plantedChapter / expectedChapter）
{{open_foreshadowings}}

【输出格式（严格 JSON，不要任何多余文字）】
{"planted":[{"content":"新伏笔的简洁描述（30字内）","expectedChapter":预期回收章节号或null}],"paidIds":[被本章回收的已知伏笔 id 数组]}

要求：
- planted 不要重复【已知未回收伏笔】中已存在的条目。
- paidIds 只填【已知未回收伏笔】中确实在本章被回收的项的 id（数字），没有则填空数组 []。
- expectedChapter 无法判断时填 null。
- 若本章既无新伏笔也无回收，输出 {"planted":[],"paidIds":[]}。`,
  },

  // ================================================================
  // 角色卡 currentState 更新（JSON 输出）
  // ================================================================

  {
    key: 'update_character_cards',
    name: '更新角色卡动态状态',
    description: '定稿后分析章节内容，以 JSON 格式返回有变化的角色的 currentState 字段，用于自动更新角色卡',
    systemRole: '你是一位严谨的小说角色档案管理员，擅长追踪角色多维状态变化。',
    variables: {
      chapter_content: '章节正文内容',
      chapter_number: '章节编号',
      existing_cards_json: '现有角色卡 JSON 数组（包含 name/role 等基础信息）',
    },
    content: `请根据章节内容，以 JSON 格式返回在本章中发生状态变化的角色的最新状态。

【本章内容（第{{chapter_number}}章）】
{{chapter_content}}

【现有角色卡（基础信息）】
{{existing_cards_json}}

---

【任务要求】
1. 分析并在 \`updates\` 中提取已有角色（从提供的现有角色卡中找）发生状态变化的信息。
2. 分析并在 \`newCharacters\` 中提取本章新出场的重要角色（不要包含路人或已死无后续影响的龙套）。
3. \`currentState\` 字段说明：
   - location: 当前所在位置/阵营（字符串）
   - powerLevel: 修为境界/能力等级（字符串）
   - physicalState: 身体状态，按「部位·程度·起始章节」记录（如「右膝擦伤·轻微·第2章」；无伤写「正常」）；旧伤未变化时保留原值原样，不要因本章没写就清空，也不要把无关旧伤堆在一起（字符串，80字以内）
   - mentalState: 心理状态，当前愿望/恐惧/心态（字符串）
   - keyItems: 当前持有的关键道具/资源（字符串）
   - recentEvents: 本章发生的最重要事件（字符串，50字以内）
   - knownInfo: 【累积维护】该角色截至本章已经知晓的关键信息/秘密/情报，尤其是与其他角色存在信息差的部分（谁不知道什么）。请完整列出（含往期已知的，不要只写本章新增）；确无特别信息时可留空（字符串，100字以内）
   - speechStyle: 【仅在该角色说话方式有鲜明特征时才填】把其口头禅/句式/语气习惯提炼成一句话（如"爱用反问、句尾常带'懂?'、话少而冲"）；没有明显特征就留空。用于在角色卡尚无说话风格档案时自动初始化，不必每章重复填（字符串，60字以内）
   - talents: 【动态·结构化】天赋/体质/血脉等先天或觉醒能力，字符串数组（如 ["十倍痛觉","浊息亲和"]）；本章有新增或变化才填，无变化可省略该字段
   - skills: 【动态·结构化】已掌握的功法/技能/招式，字符串数组（如 ["斩铁式","血锈铭域"]）；本章有新增或变化才填，无变化可省略该字段
   - updatedAtChapter: 固定填写 {{chapter_number}}（数字）

【固定档案禁止改写】外貌、性格、背景故事、动机、人物弧光、关系等固定档案不属于 currentState，一律不要输出，即使本章剧情涉及它们。

【输出格式（JSON）】
{
  "updates": [
    {
      "name": "已有角色的精确名字",
      "currentState": {
        "location": "...",
        "powerLevel": "...",
        "physicalState": "...",
        "mentalState": "...",
        "keyItems": "...",
        "recentEvents": "...",
        "knownInfo": "...",
        "speechStyle": "",
        "talents": [],
        "skills": [],
        "updatedAtChapter": {{chapter_number}}
      }
    }
  ],
  "newCharacters": [
    {
      "name": "新角色名字",
      "role": "主要人物/反派/配角/导师",
      "currentState": {
        "location": "...",
        "powerLevel": "...",
        "physicalState": "...",
        "mentalState": "...",
        "keyItems": "...",
        "recentEvents": "...",
        "knownInfo": "...",
        "speechStyle": "",
        "talents": [],
        "skills": [],
        "updatedAtChapter": {{chapter_number}}
      }
    }
  ]
}

如果本章无任何角色发生状态变化且无新角色，返回 {"updates": [], "newCharacters": []}。`,
    contentLocalized: {
      en: `Based on the chapter content, return the latest states of characters who underwent changes in this chapter in JSON format.

【This Chapter's Content (Chapter {{chapter_number}})】
{{chapter_content}}

【Existing Character Cards (Basic Info)】
{{existing_cards_json}}

---

【Task Requirements】
1. Analyze and extract in \`updates\` the state changes of existing characters (found among the provided character cards).
2. Analyze and extract in \`newCharacters\` any important new characters appearing in this chapter (exclude background extras or dead characters with no further impact).
3. \`currentState\` field description:
   - location: current location / faction (string)
   - powerLevel: cultivation level / ability tier (string)
   - physicalState: physical condition including injuries / buffs / appearance changes (string)
   - mentalState: psychological state, current wish / fear / mindset (string)
   - keyItems: currently held key items / resources (string)
   - recentEvents: most important event in this chapter (string, under 50 words)
   - talents: 【dynamic · structured】innate or awakened traits (e.g. ["tenfold pain","turbid-breath affinity"]) as a string array; only include when new or changed in this chapter, otherwise omit
   - skills: 【dynamic · structured】techniques / martial arts / spells already mastered as a string array; only include when new or changed, otherwise omit
   - updatedAtChapter: fixed value {{chapter_number}} (number)

【Fixed profile is read-only】Appearance, personality, background, motivation, character arc and relationships are fixed profile fields and must NOT be output in currentState.

【Output Format (JSON)】
{
  "updates": [
    {
      "name": "Exact name of existing character",
      "currentState": {
        "location": "...",
        "powerLevel": "...",
        "physicalState": "...",
        "mentalState": "...",
        "keyItems": "...",
        "recentEvents": "...",
        "talents": [],
        "skills": [],
        "updatedAtChapter": {{chapter_number}}
      }
    }
  ],
  "newCharacters": [
    {
      "name": "New character name",
      "role": "protagonist/antagonist/supporting/minor",
      "currentState": {
        "location": "...",
        "powerLevel": "...",
        "physicalState": "...",
        "mentalState": "...",
        "keyItems": "...",
        "recentEvents": "...",
        "talents": [],
        "skills": [],
        "updatedAtChapter": {{chapter_number}}
      }
    }
  ]
}

If no characters had state changes and no new characters appeared, return {"updates": [], "newCharacters": []}.`,
      ru: `На основе содержания главы верните в формате JSON最新的 состояния персонажей, которые изменились в этой главе.

【Содержание этой главы (Глава {{chapter_number}})】
{{chapter_content}}

【Существующие карточки персонажей (основная информация)】
{{existing_cards_json}}

---

【Требования к заданию】
1. Проанализируйте и извлеките в \`updates\` изменения состояний существующих персонажей (среди предоставленных карточек).
2. Проанализируйте и извлеките в \`newCharacters\` любых важных новых персонажей, появившихся в этой главе (исключайте фоновых extras или мёртвых персонажей без дальнейшего влияния).
3. Описание поля \`currentState\`:
   - location: текущее местоположение / фракция (строка)
   - powerLevel: уровень культивации / уровень способностей (строка)
   - physicalState: физическое состояние, включая травмы / баффы / внешние изменения (строка)
   - mentalState: психологическое состояние, текущее желание / страх / настрой (строка)
   - keyItems: текущие ключевые предметы / ресурсы (строка)
   - recentEvents: важнейшее событие главы (строка, до 50 слов)
   - updatedAtChapter: фиксированное значение {{chapter_number}} (число)

【Формат вывода (JSON)】
{
  "updates": [
    {
      "name": "Точное имя существующего персонажа",
      "currentState": {
        "location": "...",
        "powerLevel": "...",
        "physicalState": "...",
        "mentalState": "...",
        "keyItems": "...",
        "recentEvents": "...",
        "updatedAtChapter": {{chapter_number}}
      }
    }
  ],
  "newCharacters": [
    {
      "name": "Имя нового персонажа",
      "role": "protagonist/antagonist/supporting/minor",
      "currentState": {
        "location": "...",
        "powerLevel": "...",
        "physicalState": "...",
        "mentalState": "...",
        "keyItems": "...",
        "recentEvents": "...",
        "updatedAtChapter": {{chapter_number}}
      }
    }
  ]
}

Если ни один персонаж не изменил состояние и новых персонажей нет, верните {"updates": [], "newCharacters": []}.`
    },
    systemRoleLocalized: {
      en: 'You are a meticulous novel character file manager, skilled at tracking multi-dimensional state changes across characters.',
      ru: 'Вы — тщательный менеджер файлов персонажей романа, искусно отслеживающий многомерные изменения состояний.'
    },
  },

  // ================================================================
  // 逆向推演 — 从知识库内容反推全局配置（旧作续写）
  // ================================================================

  {
    key: 'infer_novel_config',
    name: '逆向推演全局配置',
    description: '从已有小说内容（知识库采样片段）反推出小说配置、四段架构和主角色卡，用于旧作续写场景',
    systemRole: '你是一位顶级网文主编和资深阅读分析师，擅长从已有作品中逆向推演设定体系。',
    variables: {
      sample_content: '知识库代表性采样内容（开头+中段+结尾）',
    },
    content: `请根据以下已有小说内容片段，逆向推演出这部小说的完整设定体系，用于支持续写工作。

【已有内容样本】
{{sample_content}}

---

请严格按照以下 JSON 格式返回分析结果：

{
  "novelConfig": {
    "genre": "主类型（玄幻/仙侠/都市/科幻/历史/悬疑/游戏/军事/奇幻/武侠/现实/其他）",
    "targetAudience": "受众（男频/女频/通用）",
    "subGenre": "细分类型及标签",
    "coreOutline": "核心大纲（150字以上，含主线目标、核心冲突、故事走向）",
    "worldSetting": "世界观背景与力量体系",
    "goldenFinger": "主角金手指/核心能力体系",
    "protagonistProfile": "主角人设（性格、背景、核心驱动力）",
    "globalGuidance": "根据已有内容归纳的全局写作风格与节奏要求"
  },
  "architectureFiles": {
    "premise": "核心故事前提文本（200字以内的高度浓缩核心）",
    "characters": "已知主要角色的关系网与动力学分析",
    "worldbuilding": "世界观矩阵（力量体系、阶层结构、重要场景）",
    "synopsis": "已知的情节走向分析（含已完成的部分和推测的后续走向）"
  },
  "characterCards": [
    {
      "name": "角色名",
      "role": "protagonist/antagonist/supporting/minor",
      "gender": "性别",
      "age": "年龄或阶段",
      "appearance": "外貌描写",
      "personality": "性格特征",
      "background": "背景故事",
      "abilities": "能力/技能",
      "motivation": "核心动机",
      "relationships": "关系网",
      "arc": "已知成长轨迹",
      "notes": "其他注意事项",
      "currentState": {
        "location": "最后已知位置",
        "powerLevel": "当前境界/能力等级",
        "physicalState": "当前身体状态",
        "mentalState": "当前心理状态",
        "keyItems": "当前持有的关键道具",
        "recentEvents": "最近发生的重要事件",
        "updatedAtChapter": 0
      }
    }
  ]
}

要求：
1. characterCards 仅包含主角和重要配角（3-8人），不要填写次要龙套
2. 所有字段基于内容推断，未能确定的字段填写"（待确认）"
3. currentState 应基于最新内容（结尾采样）推断，不是初始状态`,
    contentLocalized: {
      en: `Based on the following existing novel content excerpts, reverse-engineer the complete setting system of this novel to support continuation work.

【Existing Content Sample】
{{sample_content}}

---

Please return the analysis results strictly in the following JSON format:

{
  "novelConfig": {
    "genre": "Primary genre (fantasy / xianxia / urban / sci-fi / historical / mystery / gaming / military / wuxia / realism / other)",
    "targetAudience": "Target audience (male-oriented / female-oriented / general)",
    "subGenre": "Sub-genre and tags",
    "coreOutline": "Core outline (150+ words, including main-line objective, core conflict, story trajectory)",
    "worldSetting": "World background and power system",
    "goldenFinger": "Protagonist's golden finger / core ability system",
    "protagonistProfile": "Protagonist profile (personality, background, core motivation)",
    "globalGuidance": "Global writing style and pacing requirements inferred from existing content"
  },
  "architectureFiles": {
    "premise": "Core story premise text (under 200 words, highly condensed)",
    "characters": "Known main characters' relationship web and dynamics analysis",
    "worldbuilding": "Worldbuilding matrix (power system, class structure, key locations)",
    "synopsis": "Known plot trajectory analysis (including completed portions and inferred future trajectory)"
  },
  "characterCards": [
    {
      "name": "Character name",
      "role": "protagonist/antagonist/supporting/minor",
      "gender": "Gender",
      "age": "Age or life stage",
      "appearance": "Appearance description",
      "personality": "Personality traits",
      "background": "Backstory",
      "abilities": "Abilities / skills",
      "motivation": "Core motivation",
      "relationships": "Relationship web",
      "arc": "Known growth trajectory",
      "notes": "Other notes",
      "currentState": {
        "location": "Last known location",
        "powerLevel": "Current level / ability tier",
        "physicalState": "Current physical condition",
        "mentalState": "Current psychological state",
        "keyItems": "Currently held key items",
        "recentEvents": "Most recent important events",
        "updatedAtChapter": 0
      }
    }
  ]
}

Requirements:
1. characterCards should only include the protagonist and key supporting characters (3–8), not minor extras.
2. All fields are inferred from the content; undetermined fields should be filled with "(TBD)".
3. currentState should be inferred from the latest content (ending sample), not the initial state.`,
      ru: `На основе следующих отрывков из существующего романа выполните обратное проектирование полной системы настроек этого романа для поддержки работы по продолжению.

【Образец существующего содержания】
{{sample_content}}

---

Выведите результаты анализа строго в следующем формате JSON:

{
  "novelConfig": {
    "genre": "Основной жанр (фэнтези / сянься / городское / научная фантастика / исторический / детектив / игровые / военный / уся / реализм / другое)",
    "targetAudience": "Целевая аудитория (мужская / женская / универсальная)",
    "subGenre": "Поджанр и теги",
    "coreOutline": "Основной конспект (150+ слов, включая главную цель, основной конфликт, траекторию истории)",
    "worldSetting": "Фон мира и система сил",
    "goldenFinger": "Золотой палец героя / система основных способностей",
    "protagonistProfile": "Профиль героя (характер, предыстория, основная мотивация)",
    "globalGuidance": "Глобальные требования к стилю и темпу, выведенные из существующего контента"
  },
  "architectureFiles": {
    "premise": "Текст основной сюжетной посылки (до 200 слов, высоко концентрированный)",
    "characters": "Известная сеть отношений и динамика ключевых персонажей",
    "worldbuilding": "Матрица мироздания (система сил, классовая структура, ключевые локации)",
    "synopsis": "Анализ известной траектории сюжета (включая завершённые части и предполагаемую дальнейшую траекторию)"
  },
  "characterCards": [
    {
      "name": "Имя персонажа",
      "role": "protagonist/antagonist/supporting/minor",
      "gender": "Пол",
      "age": "Возраст или этап жизни",
      "appearance": "Описание внешности",
      "personality": "Черты характера",
      "background": "Предыстория",
      "abilities": "Способности / навыки",
      "motivation": "Основная мотивация",
      "relationships": "Сеть отношений",
      "arc": "Известная траектория развития",
      "notes": "Другие заметки",
      "currentState": {
        "location": "Последнее известное местоположение",
        "powerLevel": "Текущий уровень",
        "physicalState": "Текущее физическое состояние",
        "mentalState": "Текущее психологическое состояние",
        "keyItems": "Текущие ключевые предметы",
        "recentEvents": "Последние важные события",
        "updatedAtChapter": 0
      }
    }
  ]
}

Требования:
1. characterCards должны включать только главного героя и ключевых второстепенных персонажей (3–8), не фоновых extras.
2. Все поля выводятся из содержания; неопределённые поля заполняются «(уточнить)».
3. currentState выводится из самого позднего контента (образец финала), а не из начального состояния.`
    },
    systemRoleLocalized: {
      en: 'You are a top-tier web novel editor and seasoned literary analyst, skilled at reverse-engineering setting systems from existing works.',
      ru: 'Вы — ведущий редактор веб-романов и опытный литературный аналитик, искусно выполняющий обратное проектирование систем настроек из существующих произведений.'
    },
  },

  // ================================================================
  // 架构生成 — 从角色图谱提取初始角色卡
  // ================================================================

  {
    key: 'extract_initial_characters',
    name: '提取初始角色卡',
    description: '从角色图谱纯文本中提取结构化角色卡数据，用于架构生成后自动创建角色卡 JSON 文件',
    systemRole: '你是一位专业的小说数据结构化专家。',
    variables: {
      character_dynamics: '角色图谱纯文本',
      genre: '小说类型',
    },
    content: `请从以下角色图谱文本中提取所有重要角色的结构化信息。

【角色图谱文本】
{{character_dynamics}}

【小说类型】
{{genre}}

【任务要求】
1. 提取所有在图谱中明确描述的角色（主角、反派、重要配角），不要遗漏。
2. 龙套或仅一笔带过的角色不用提取。
3. 所有字段基于图谱内容提取。如果图谱中未明确描写外貌，请务必根据角色的身份背景与性格推测并补充一段丰满的标志性外貌描写（外貌特征绝对不要留空或写未知）。未能确定的其他次要字段可填写空字符串。
4. role 字段仅限以下取值：protagonist（主角）、antagonist（反派）、supporting（配角）、minor（龙套）。
5. currentState 是角色的初始状态（故事开始时），updatedAtChapter 固定为 0。

【输出格式】
必须返回一个 JSON 对象，格式如下（characters 数组包含所有角色）：
{
  "characters": [
    {
      "name": "角色名",
      "role": "protagonist",
      "gender": "性别",
      "age": "年龄或年龄段",
      "appearance": "外貌特征",
      "personality": "性格特点",
      "background": "背景故事",
      "abilities": "能力/技能/修为",
      "motivation": "核心动机与渴望",
      "relationships": "与其他角色的关系",
      "arc": "预期的角色弧光/成长轨迹",
      "notes": "其他补充说明",
      "currentState": {
        "location": "初始位置",
        "powerLevel": "初始境界/能力等级",
        "physicalState": "初始身体状态",
        "mentalState": "初始心理状态",
        "keyItems": "初始持有道具",
        "recentEvents": "故事开始前的背景事件",
        "updatedAtChapter": 0
      }
    }
  ]
}

如果图谱中没有任何可提取的角色，返回 {"characters": []}。`,
    contentLocalized: {
      en: `Please extract all important characters' structured information from the following character dynamics text.

【Character Dynamics Text】
{{character_dynamics}}

【Novel Genre】
{{genre}}

【Task Requirements】
1. Extract all clearly described characters in the dynamics (protagonist, antagonist, key supporting characters) — do not omit any.
2. Do not extract background extras or characters mentioned only in passing.
3. All fields are extracted from the dynamics text. If the dynamics do not explicitly describe appearance, you MUST infer and provide a rich signature appearance description based on the character's background and personality (appearance must NEVER be left blank or marked as unknown). Other minor fields that cannot be determined may be left as empty strings.
4. The role field may only have these values: protagonist, antagonist, supporting, minor.
5. currentState represents the character's initial state (at story start); updatedAtChapter is fixed at 0.

【Output Format】
Must return a JSON object in the following format (characters array contains all characters):
{
  "characters": [
    {
      "name": "Character name",
      "role": "protagonist",
      "gender": "Gender",
      "age": "Age or age range",
      "appearance": "Physical description",
      "personality": "Personality traits",
      "background": "Backstory",
      "abilities": "Abilities / skills / cultivation",
      "motivation": "Core motivation and desires",
      "relationships": "Relationships with other characters",
      "arc": "Expected character arc / growth trajectory",
      "notes": "Other supplementary notes",
      "currentState": {
        "location": "Initial location",
        "powerLevel": "Initial level / ability tier",
        "physicalState": "Initial physical condition",
        "mentalState": "Initial psychological state",
        "keyItems": "Initially held items",
        "recentEvents": "Background events before story start",
        "updatedAtChapter": 0
      }
    }
  ]
}

If the dynamics contain no extractable characters, return {"characters": []}.`,
      ru: `Пожалуйста, извлеките всю структурированную информацию о важных персонажах из следующего текста динамики персонажей.

【Текст динамики персонажей】
{{character_dynamics}}

【Жанр романа】
{{genre}}

【Требования к заданию】
1. Извлеките всех чётко описанных персонажей (главного героя, антагониста, ключевых второстепенных) — не пропускайте ни одного.
2. Не извлекайте фоновых extras или персонажей, упомянутых лишь мимоходом.
3. Все поля извлекаются из текста динамики. Если динамика не описывает внешность, вы ОБЯЗАНЫ вывести и предоставить богатое описание характерной внешности на основе предыстории и характера персонажа (внешность НИКОГДА не должна оставаться пустой или помечаться как неизвестная). Другие второстепенные поля, которые невозможно определить, могут быть оставлены пустыми строками.
4. Поле role может принимать только значения: protagonist, antagonist, supporting, minor.
5. currentState отражает начальное состояние персонажа (в начале истории); updatedAtChapter фиксируется на 0.

【Формат вывода】
Обязательно верните объект JSON в следующем формате (массив characters содержит всех персонажей):
{
  "characters": [
    {
      "name": "Имя персонажа",
      "role": "protagonist",
      "gender": "Пол",
      "age": "Возраст или возрастная категория",
      "appearance": "Описание внешности",
      "personality": "Черты характера",
      "background": "Предыстория",
      "abilities": "Способности / навыки / уровень культивации",
      "motivation": "Основная мотивация и желания",
      "relationships": "Отношения с другими персонажами",
      "arc": "Ожидаемая арка персонажа / траектория развития",
      "notes": "Другие дополнительные заметки",
      "currentState": {
        "location": "Начальное местоположение",
        "powerLevel": "Начальный уровень",
        "physicalState": "Начальное физическое состояние",
        "mentalState": "Начальное психологическое состояние",
        "keyItems": "Начальные предметы",
        "recentEvents": "Предысторические события до начала истории",
        "updatedAtChapter": 0
      }
    }
  ]
}

Если в динамике нет извлекаемых персонажей, верните {"characters": []}.`
    },
    systemRoleLocalized: {
      en: 'You are a professional novel data structuring expert.',
      ru: 'Вы — профессиональный эксперт по структурированию данных романа.'
    },
  },

  // ================================================================
  // 逆向推演 — 按章蓝图精准推演（导入已有小说用）
  // ================================================================

  {
    key: 'infer_single_chapter_blueprint',
    name: '逆向推演单章蓝图',
    description: '从已有小说章节正文高精度反推出该章的结构化蓝图信息，用于导入旧作场景',
    systemRole: '你是一位专业的网文结构分析师，擅长从正文中提取结构化蓝图信息。',
    variables: {
      chapter_content: '本章正文全文',
      chapter_number: '本章序号',
      chapter_title: '本章标题（来自拆章）',
      novel_config_summary: '全局配置脱水版',
    },
    content: `请阅读以下已有章节正文，从中提取结构化蓝图信息。

【全局小说设定概要】
{{novel_config_summary}}

【章节信息】
- 章节序号：第 {{chapter_number}} 章
- 拆章标题：{{chapter_title}}

【本章正文】
{{chapter_content}}

---

${CHAPTER_TITLE_RULES}

请严格按以下 JSON 格式输出本章蓝图：

{
  "chapterNumber": {{chapter_number}},
  "title": "从正文内容中提炼、并符合【章节命名规则】的标题（如果拆章标题已经符合规则可保留）",
  "role": "本章在全书中的角色（起、承、转、合、伏笔、高潮、过渡 等）",
  "purpose": "本章主角最想解决的核心问题（一句话）",
  "characters": ["本章出场的重要角色名"],
  "keyEvents": "本章核心事件概述（100-150字，包含因果关系和结果）",
  "suspenseHook": "章末留下的悬念或钩子（一句话）"
}

要求：
1. keyEvents 必须基于正文实际内容提取，不可臆造。
2. characters 只列主要互动角色名（3-5个），不要列龙套。
3. role 从正文的叙事功能判断（建置/发展/转折/高潮/结局/过渡等）。
4. 仅输出 JSON，不要任何额外文字。`,
    contentLocalized: {
      en: `Please read the following existing chapter text and extract structured blueprint information from it.

【Global Novel Setting Summary】
{{novel_config_summary}}

【Chapter Info】
- Chapter number: {{chapter_number}}
- Split chapter title: {{chapter_title}}

【This Chapter's Full Text】
{{chapter_content}}

---

Please output this chapter's blueprint strictly in the following JSON format:

{
  "chapterNumber": {{chapter_number}},
  "title": "Precise chapter title distilled from the text (retain if the split title is already good)",
  "role": "This chapter's role in the overall novel (setup / development / turning point / climax / resolution / transition, etc.)",
  "purpose": "The core problem the protagonist most wants to solve this chapter (one sentence)",
  "characters": ["Important character names appearing in this chapter"],
  "keyEvents": "Summary of core events in this chapter (100–150 words, including cause-and-effect and outcome)",
  "suspenseHook": "Cliffhanger or hook left at the end (one sentence)"
}

Requirements:
1. keyEvents must be extracted from the actual text — do not fabricate.
2. characters should only list main interacting characters (3–5), not extras.
3. role is determined by the narrative function in the text (setup / development / turning point / climax / resolution / transition, etc.).
4. Output only JSON — no additional text.`,
      ru: `Пожалуйста, прочитайте следующий текст существующей главы и извлеките из него структурированную информацию о плане.

【Общая сводка настроек романа】
{{novel_config_summary}}

【Информация о главе】
- Номер главы: {{chapter_number}}
- Заголовок по разбиению: {{chapter_title}}

【Полный текст этой главы】
{{chapter_content}}

---

Выведите план этой главы строго в следующем формате JSON:

{
  "chapterNumber": {{chapter_number}},
  "title": "Точный заголовок главы, извлечённый из текста (сохраните, если заголовок по разбиению уже хорош)",
  "role": "Роль этой главы в общем романе (завязка / развитие / поворотный момент / кульминация / развязка / переход и т.д.)",
  "purpose": "Основная проблема, которую герой хочет решить в этой главе (одно предложение)",
  "characters": ["Имена важных персонажей, появляющихся в этой главе"],
  "keyEvents": "Краткое изложение основных событий главы (100–150 слов, включая причинно-следственные связи и результат)",
  "suspenseHook": "Интрига или крючок, оставленный в конце (одно предложение)"
}

Требования:
1. keyEvents должны быть извлечены из фактического текста — не придумывайте.
2. characters должны включать только основных взаимодействующих персонажей (3–5), не фоновых extras.
3. role определяется повествовательной функцией в тексте (завязка / развитие / поворотный момент / кульминация / развязка / переход и т.д.).
4. Выводите только JSON — никакого дополнительного текста.`
    },
    systemRoleLocalized: {
      en: 'You are a professional web novel structural analyst, skilled at extracting structured blueprint information from prose.',
      ru: 'Вы — профессиональный структурный аналитик веб-романов, искусно извлекающий структурированную информацию о плане из прозы.'
    },
  },

  // ================================================================
  // 逆向推演 — 向量采样增强版配置推演（导入已有小说用）
  // ================================================================

  {
    key: 'infer_novel_config_with_vectors',
    name: '向量采样增强推演',
    description: '利用向量检索采样的精确内容片段，增强全局配置推演的准确度',
    systemRole: '你是一位顶级网文主编和资深阅读分析师，擅长从已有作品中逆向推演设定体系。',
    variables: {
      sampled_worldview: '向量检索：世界观与力量体系相关片段',
      sampled_protagonist: '向量检索：主角设定与金手指相关片段',
      sampled_conflict: '向量检索：核心矛盾与敌对势力相关片段',
      sampled_style: '向量检索：写作风格与叙事视角相关片段',
      first_chapter: '第一章正文（开局风格参考）',
      latest_chapter: '最新一章正文（当前进度参考）',
      total_chapters: '已有总章数',
    },
    content: `请根据以下从小说中精准提取的关键片段，逆向推演出这部小说的完整设定体系。

【第一章正文（开局风格参考）】
{{first_chapter}}

【最新一章正文（当前进度参考）】
{{latest_chapter}}

【总章数】{{total_chapters}} 章

【向量检索精选片段 — 世界观与力量体系】
{{sampled_worldview}}

【向量检索精选片段 — 主角设定与金手指】
{{sampled_protagonist}}

【向量检索精选片段 — 核心矛盾与敌对势力】
{{sampled_conflict}}

【向量检索精选片段 — 写作风格与叙事手法】
{{sampled_style}}

---

请严格按照以下 JSON 格式返回分析结果：

{
  "novelConfig": {
    "genre": "主类型（玄幻/仙侠/都市/科幻/历史/悬疑/游戏/军事/奇幻/武侠/现实/其他）",
    "targetAudience": "受众（男频/女频/通用）",
    "subGenre": "细分类型及标签",
    "plotStructure": "故事结构（three_act/heros_journey/save_the_cat/kishotenketsu/multi_thread/freeform）",
    "narrativePOV": "叙事视角（third_limited/first_person/third_omniscient/multi_pov）",
    "coreOutline": "核心大纲（150字以上，含主线目标、核心冲突、故事走向）",
    "worldSetting": "世界观背景与力量体系",
    "goldenFinger": "主角金手指/核心能力体系",
    "protagonistProfile": "主角人设（性格、背景、核心驱动力）",
    "globalGuidance": "根据已有内容归纳的全局写作风格与节奏要求"
  },
  "architectureFiles": {
    "premise": "核心故事前提文本（200字以内的高度浓缩核心）",
    "characters": "已知主要角色的关系网与动力学分析",
    "worldbuilding": "世界观矩阵（力量体系、阶层结构、重要场景）",
    "synopsis": "已知的情节走向分析（含已完成的部分和推测的后续走向）"
  },
  "characterCards": [
    {
      "name": "角色名",
      "role": "protagonist/antagonist/supporting/minor",
      "gender": "性别",
      "age": "年龄或阶段",
      "appearance": "外貌描写",
      "personality": "性格特征",
      "background": "背景故事",
      "abilities": "能力/技能",
      "motivation": "核心动机",
      "relationships": "关系网",
      "arc": "已知成长轨迹",
      "notes": "其他注意事项",
      "currentState": {
        "location": "最后已知位置",
        "powerLevel": "当前境界/能力等级",
        "physicalState": "当前身体状态",
        "mentalState": "当前心理状态",
        "keyItems": "当前持有的关键道具",
        "recentEvents": "最近发生的重要事件",
        "updatedAtChapter": 0
      }
    }
  ]
}

要求：
1. characterCards 仅包含主角和重要配角（3-8人），不要填写次要龙套
2. 所有字段基于检索片段推断，未能确定的填写"（待确认）"
3. currentState 应基于最新章节推断当前状态，而非初始状态
4. plotStructure 和 narrativePOV 请根据实际叙事特征判断，而非猜测`,
    contentLocalized: {
      en: `Based on the following precisely extracted key passages from the novel, reverse-engineer the complete setting system of this novel.

【Chapter 1 Full Text (opening style reference)】
{{first_chapter}}

【Latest Chapter Full Text (current progress reference)】
{{latest_chapter}}

【Total chapters】{{total_chapters}}

【Vector Search Selected Passages — Worldbuilding & Power System】
{{sampled_worldview}}

【Vector Search Selected Passages — Protagonist Settings & Golden Finger】
{{sampled_protagonist}}

【Vector Search Selected Passages — Core Conflicts & Antagonist Forces】
{{sampled_conflict}}

【Vector Search Selected Passages — Writing Style & Narrative Techniques】
{{sampled_style}}

---

Please return the analysis results strictly in the following JSON format:

{
  "novelConfig": {
    "genre": "Primary genre (fantasy / xianxia / urban / sci-fi / historical / mystery / gaming / military / wuxia / realism / other)",
    "targetAudience": "Target audience (male-oriented / female-oriented / general)",
    "subGenre": "Sub-genre and tags",
    "plotStructure": "Story structure (three_act / heros_journey / save_the_cat / kishotenketsu / multi_thread / freeform)",
    "narrativePOV": "Narrative POV (third_limited / first_person / third_omniscient / multi_pov)",
    "coreOutline": "Core outline (150+ words, including main-line objective, core conflict, story trajectory)",
    "worldSetting": "World background and power system",
    "goldenFinger": "Protagonist's golden finger / core ability system",
    "protagonistProfile": "Protagonist profile (personality, background, core motivation)",
    "globalGuidance": "Global writing style and pacing requirements inferred from existing content"
  },
  "architectureFiles": {
    "premise": "Core story premise text (under 200 words, highly condensed)",
    "characters": "Known main characters' relationship web and dynamics analysis",
    "worldbuilding": "Worldbuilding matrix (power system, class structure, key locations)",
    "synopsis": "Known plot trajectory analysis (including completed portions and inferred future trajectory)"
  },
  "characterCards": [
    {
      "name": "Character name",
      "role": "protagonist/antagonist/supporting/minor",
      "gender": "Gender",
      "age": "Age or life stage",
      "appearance": "Appearance description",
      "personality": "Personality traits",
      "background": "Backstory",
      "abilities": "Abilities / skills",
      "motivation": "Core motivation",
      "relationships": "Relationship web",
      "arc": "Known growth trajectory",
      "notes": "Other notes",
      "currentState": {
        "location": "Last known location",
        "powerLevel": "Current level / ability tier",
        "physicalState": "Current physical condition",
        "mentalState": "Current psychological state",
        "keyItems": "Currently held key items",
        "recentEvents": "Most recent important events",
        "updatedAtChapter": 0
      }
    }
  ]
}

Requirements:
1. characterCards should only include the protagonist and key supporting characters (3–8), not minor extras.
2. All fields are inferred from the retrieved passages; undetermined fields should be filled with "(TBD)".
3. currentState should be inferred from the latest chapter, not the initial state.
4. Determine plotStructure and narrativePOV based on actual narrative characteristics, not guesses.`,
      ru: `На основе следующих точно извлечённых ключевых отрывков из романа выполните обратное проектирование полной системы настроек этого романа.

【Полный текст Главы 1 (образец начального стиля)】
{{first_chapter}}

【Полный текст последней главы (образец текущего прогресса)】
{{latest_chapter}}

【Общее количество глав】{{total_chapters}}

【Избранные отрывки из векторного поиска — Мироздание и система сил】
{{sampled_worldview}}

【Избранные отрывки из векторного поиска — Настройки героя и золотой палец】
{{sampled_protagonist}}

【Избранные отрывки из векторного поиска — Основные конфликты и противостоящие силы】
{{sampled_conflict}}

【Избранные отрывки из векторного поиска — Стиль написания и повествовательные приёмы】
{{sampled_style}}

---

Выведите результаты анализа строго в следующем формате JSON:

{
  "novelConfig": {
    "genre": "Основной жанр (фэнтези / сянься / городское / научная фантастика / исторический / детектив / игровые / военный / уся / реализм / другое)",
    "targetAudience": "Целевая аудитория (мужская / женская / универсальная)",
    "subGenre": "Поджанр и теги",
    "plotStructure": "Структура истории (three_act / heros_journey / save_the_cat / kishotenketsu / multi_thread / freeform)",
    "narrativePOV": "Точка зрения повествования (third_limited / first_person / third_omniscient / multi_pov)",
    "coreOutline": "Основной конспект (150+ слов, включая главную цель, основной конфликт, траекторию истории)",
    "worldSetting": "Фон мира и система сил",
    "goldenFinger": "Золотой палец героя / система основных способностей",
    "protagonistProfile": "Профиль героя (характер, предыстория, основная мотивация)",
    "globalGuidance": "Глобальные требования к стилю и темпу, выведенные из существующего контента"
  },
  "architectureFiles": {
    "premise": "Текст основной сюжетной посылки (до 200 слов, высоко концентрированный)",
    "characters": "Известная сеть отношений и динамика ключевых персонажей",
    "worldbuilding": "Матрица мироздания (система сил, классовая структура, ключевые локации)",
    "synopsis": "Анализ известной траектории сюжета (включая завершённые части и предполагаемую дальнейшую траекторию)"
  },
  "characterCards": [
    {
      "name": "Имя персонажа",
      "role": "protagonist/antagonist/supporting/minor",
      "gender": "Пол",
      "age": "Возраст или этап жизни",
      "appearance": "Описание внешности",
      "personality": "Черты характера",
      "background": "Предыстория",
      "abilities": "Способности / навыки",
      "motivation": "Основная мотивация",
      "relationships": "Сеть отношений",
      "arc": "Известная траектория развития",
      "notes": "Другие заметки",
      "currentState": {
        "location": "Последнее известное местоположение",
        "powerLevel": "Текущий уровень",
        "physicalState": "Текущее физическое состояние",
        "mentalState": "Текущее психологическое состояние",
        "keyItems": "Текущие ключевые предметы",
        "recentEvents": "Последние важные события",
        "updatedAtChapter": 0
      }
    }
  ]
}

Требования:
1. characterCards должны включать только главного героя и ключевых второстепенных персонажей (3–8), не фоновых extras.
2. Все поля выводятся из полученных отрывков; неопределённые поля заполняются «(уточнить)».
3. currentState выводится из последней главы, а не из начального состояния.
4. Определите plotStructure и narrativePOV на основе фактических повествовательных характеристик, а не догадок.`
    },
    systemRoleLocalized: {
      en: 'You are a top-tier web novel editor and seasoned literary analyst, skilled at reverse-engineering setting systems from existing works.',
      ru: 'Вы — ведущий редактор веб-романов и опытный литературный аналитик, искусно выполняющий обратное проектирование систем настроек из существующих произведений.'
    },
  },
]

/** 全局自定义覆盖 Prompt 缓存（F:\MoShu\config/prompts/） */
const customPrompts: Map<string, PromptTemplate> = new Map()
const archivedGlobalPrompts = new Map<string, PromptTemplate>()
let customPromptsLoaded = false
let customPromptLoad = 0

/** 项目级自定义覆盖 Prompt 缓存（{project}/.moshu/prompts/） */
const projectCustomPrompts: Map<string, PromptTemplate> = new Map()
let projectPromptPath = ''
let projectPromptLoad = 0

function needsLegacyAssignment(template: PromptTemplate): boolean {
  if (template.scopeVersion === 1) return false
  const body = [template.content, template.systemRole, ...Object.values(template.contentLocalized ?? {})].join('\n')
  return /1\s*\/\s*4\s*铁律|平台通用[·・]冷硬求生|全城公告[^\n]{0,30}散点投放|【属性账】[^\n]*心识[^\n]*体魄|试炼门[^\n]*T1[–—-]T7/.test(body)
}

/** Legacy overrides remain on disk and available in settings after replacement. */
export function getLegacyGlobalPrompt(key: string): PromptTemplate | undefined {
  const template = customPrompts.get(key)
  return template && needsLegacyAssignment(template) ? template : archivedGlobalPrompts.get(key)
}

export function clearProjectCustomPrompts(): void {
  projectPromptLoad++
  projectPromptPath = ''
  projectCustomPrompts.clear()
}

/** 加载全局自定义 Prompt 覆盖（从 F:\MoShu\config/prompts/ 目录） */
export async function loadCustomPrompts(): Promise<void> {
  const load = ++customPromptLoad
  const loaded = new Map<string, PromptTemplate>()
  const archived = new Map<string, PromptTemplate>()
  try {
    const { ipc } = await import('./ipc-client')
    if (!ipc.isElectron) return

    const moshuHome = await ipc.invoke('config:get-moshu-home')
    const promptsDir = `${moshuHome}/prompts`

    await _loadPromptsFromDir(promptsDir, loaded, archived)
    if (load !== customPromptLoad) return
    customPrompts.clear()
    archivedGlobalPrompts.clear()
    for (const [key, template] of loaded) customPrompts.set(key, template)
    for (const [key, template] of archived) archivedGlobalPrompts.set(key, template)
    customPromptsLoaded = true
    console.log(`[MoShu Prompts] 已加载 ${customPrompts.size} 个全局自定义覆盖`)
  } catch {
    // prompts 目录可能不存在，忽略
    if (load === customPromptLoad) customPromptsLoaded = true
  }
}

/** 加载项目级自定义 Prompt 覆盖（从 {projectPath}/.moshu/prompts/ 目录） */
export async function loadProjectCustomPrompts(projectPath: string): Promise<void> {
  clearProjectCustomPrompts()
  projectPromptPath = projectPath
  const load = projectPromptLoad
  const loaded = new Map<string, PromptTemplate>()
  try {
    const promptsDir = `${projectPath}/.moshu/prompts`

    await _loadPromptsFromDir(promptsDir, loaded)
    if (load !== projectPromptLoad) return
    for (const [key, template] of loaded) projectCustomPrompts.set(key, template)
    console.log(`[MoShu Prompts] 已加载 ${projectCustomPrompts.size} 个项目级自定义覆盖`)
  } catch {
    // 目录不存在时忽略
  }
}

/** 内部工具：从目录加载 JSON 覆盖到指定 Map */
async function _loadPromptsFromDir(dirPath: string, target: Map<string, PromptTemplate>, archived?: Map<string, PromptTemplate>): Promise<void> {
  const { ipc } = await import('./ipc-client')
  const exists = await ipc.invoke('fs:check-exists', dirPath)
  if (!exists) return

  const files = await ipc.invoke('fs:list-dir', dirPath)
  const jsonFiles = files.filter(f => !f.isDir && (f.name.endsWith('.json') || (archived && f.name.endsWith('.pending-assignment'))))

  for (const file of jsonFiles) {
    const result = await ipc.invoke('fs:read-file', file.path)
    if (result.success && result.content.trim()) {
      try {
        const custom = JSON.parse(result.content) as PromptTemplate
        if (custom.key) {
          const destination = file.name.endsWith('.pending-assignment') ? archived : target
          destination?.set(custom.key, custom)
        }
      } catch { /* 忽略无效 JSON */ }
    }
  }
}

/** 根据 key 获取 Prompt 模板（三级优先级：项目级 > 全局级 > 内置） */
export function getPromptTemplate(key: string, scope: 'effective' | 'platform' = 'effective'): PromptTemplate | undefined {
  // 优先级 1：项目级自定义覆盖
  const projectCustom = scope === 'effective' ? projectCustomPrompts.get(key) : undefined
  if (projectCustom) return projectCustom

  // 优先级 2：全局自定义覆盖
  if (customPromptsLoaded) {
    const globalCustom = customPrompts.get(key)
    if (globalCustom && !needsLegacyAssignment(globalCustom)) return globalCustom
  }

  // 优先级 3：内置默认
  return BUILTIN_PROMPTS.find((p) => p.key === key)
}

/** 获取指定模板当前生效的来源 */
export function getPromptSource(key: string, scope: 'effective' | 'platform' = 'effective'): 'builtin' | 'global' | 'project' {
  if (scope === 'effective' && projectCustomPrompts.has(key)) return 'project'
  const global = customPrompts.get(key)
  if (customPromptsLoaded && global && !needsLegacyAssignment(global)) return 'global'
  return 'builtin'
}

/** 获取所有模板（合并自定义，保留三级覆盖优先级） */
export function getAllPromptTemplates(): PromptTemplate[] {
  const all = [...BUILTIN_PROMPTS]
  // 用全局自定义覆盖同名内置模板
  for (const [key, custom] of customPrompts) {
    if (needsLegacyAssignment(custom)) continue
    const idx = all.findIndex((p) => p.key === key)
    if (idx >= 0) {
      all[idx] = custom
    } else {
      all.push(custom)
    }
  }
  // 用项目级自定义覆盖
  for (const [key, custom] of projectCustomPrompts) {
    const idx = all.findIndex((p) => p.key === key)
    if (idx >= 0) {
      all[idx] = custom
    } else {
      all.push(custom)
    }
  }
  return all
}

/** 保存全局自定义 Prompt 到 F:\MoShu\config/prompts/ */
export async function saveCustomPrompt(template: PromptTemplate): Promise<boolean> {
  try {
    const { ipc } = await import('./ipc-client')
    const moshuHome = await ipc.invoke('config:get-moshu-home')
    const dirPath = `${moshuHome}/prompts`
    // 确保目录存在
    const exists = await ipc.invoke('fs:check-exists', dirPath)
    if (!exists) await ipc.invoke('fs:mkdir', dirPath)
    const filePath = `${dirPath}/${template.key}.json`
    const old = customPrompts.get(template.key)
    if (old && needsLegacyAssignment(old)) {
      const legacyPath = `${dirPath}/${template.key}.pending-assignment`
      if (!await ipc.invoke('fs:check-exists', legacyPath)) {
        const original = await ipc.invoke('fs:read-file', filePath)
        if (!original.success) return false
        const archival = await ipc.invoke('fs:write-file', legacyPath, original.content)
        if (!archival.success) return false
        archivedGlobalPrompts.set(template.key, old)
      }
    }

    const published: PromptTemplate = { ...template, scopeVersion: 1 }
    const result = await ipc.invoke('fs:write-file', filePath, JSON.stringify(published, null, 2))
    if (!result.success) return false
    customPromptLoad++
    customPrompts.set(template.key, published)
    customPromptsLoaded = true
    return true
  } catch {
    return false
  }
}

/** 保存项目级自定义 Prompt 到 {projectPath}/.moshu/prompts/ */
export async function saveProjectCustomPrompt(projectPath: string, template: PromptTemplate): Promise<boolean> {
  try {
    const { ipc } = await import('./ipc-client')
    const dirPath = `${projectPath}/.moshu/prompts`
    // 确保目录存在
    const exists = await ipc.invoke('fs:check-exists', dirPath)
    if (!exists) {
      await ipc.invoke('fs:mkdir', `${projectPath}/.moshu`)
      await ipc.invoke('fs:mkdir', dirPath)
    }
    const filePath = `${dirPath}/${template.key}.json`

    const result = await ipc.invoke('fs:write-file', filePath, JSON.stringify(template, null, 2))
    if (!result.success) return false
    if (projectPromptPath === projectPath) projectCustomPrompts.set(template.key, template)
    return true
  } catch {
    return false
  }
}

/** 删除全局自定义 Prompt（恢复为内置版本） */
export async function deleteCustomPrompt(key: string): Promise<boolean> {
  try {
    const legacy = customPrompts.get(key)
    if (legacy && needsLegacyAssignment(legacy)) return false
    const { ipc } = await import('./ipc-client')
    const moshuHome = await ipc.invoke('config:get-moshu-home')
    const filePath = `${moshuHome}/prompts/${key}.json`
    const exists = await ipc.invoke('fs:check-exists', filePath)
    if (exists && !(await ipc.invoke('fs:write-file', filePath, '')).success) return false
    customPromptLoad++
    customPrompts.delete(key)
    return true
  } catch {
    return false
  }
}

/** 删除项目级自定义 Prompt（恢复为全局/内置版本） */
export async function deleteProjectCustomPrompt(projectPath: string, key: string): Promise<boolean> {
  try {
    const { ipc } = await import('./ipc-client')
    const filePath = `${projectPath}/.moshu/prompts/${key}.json`
    const exists = await ipc.invoke('fs:check-exists', filePath)
    if (exists && !(await ipc.invoke('fs:write-file', filePath, '')).success) return false
    if (projectPromptPath === projectPath) projectCustomPrompts.delete(key)
    return true
  } catch {
    return false
  }
}

/** 渲染 Prompt 模板（填充变量 + 自动追加内置 systemSuffix + 空段落裁剪） */
export function renderPrompt(template: PromptTemplate, variables: Record<string, string>): string {
  let content = getLocalizedContent(template)
  for (const [key, value] of Object.entries(variables)) {
    content = content.replaceAll(`{{${key}}}`, value)
  }

  // 自动追加系统约束（始终从内置模板获取，不受用户自定义影响）
  const suffix = getEffectiveSystemSuffix(template)
  if (suffix) {
    let renderedSuffix = suffix
    for (const [key, value] of Object.entries(variables)) {
      renderedSuffix = renderedSuffix.replaceAll(`{{${key}}}`, value)
    }
    content = content + '\n\n' + renderedSuffix
  }

  // 空变量段落裁剪：当可选变量为空时，清除残留的空标签段落，避免分散 LLM 注意力
  content = content
    .replace(/\n★【[^】]*】★[：:]\s*\n?\s*$/gm, '')   // 清除空的 ★【...】★ 标签行
    .replace(/\n【[^】]*（如有[^）]*）[^】]*】\s*\n?\s*$/gm, '') // 清除空的 【...如有...】 标签行
    .replace(/\n{3,}/g, '\n\n') // 合并多余空行

  return content
}
