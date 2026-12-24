# 旧版写作条款待归属

状态：迁移审计指南，不是新的平台写作规范。旧版中依赖具体书设、题材或作者口味的条款，应先从平台默认中解绑；只有确认属于某本书时，才录入该书资料、规则或文风。

基线 SHA：`cc16457acd9bf313576b55a0fb44428a14f0f5c3`。下文“源”均指该提交中的原文；涉及当前工作树的行为时另标“当前”。

证据边界：只引用仓库源码与 `docs/design` 公共设计，不引用私人书稿。

## 处理原则

1. **先解绑，再归属。** 不得因为旧字符串曾出现在平台模板、默认风格或扫描器里，就继续对所有书生效。
2. **按来源归属。** 已在本书规则区、设定或风格档案中明确保存的条款留在该书。剩下的待作者核对并认领。
3. **按材料类型落位。** 世界事实进本书设定；硬规则进本书规则区；文风、禁词与替换进本书文风或风格档案；单章安排进章纲或本章指令。平台基础只保留与具体书无关的中性要求，参见现行 `src/services/prompts/writing-policy.ts`。
4. **相似不等于归属。** 文本匹配、旧模板位置、自动种子或扫描器命中只能证明“像旧条款”，不能代替作者确认和书内出处。
5. **待归属不删除。** 保留原文、来源与状态，默认停用；不静默并入平台，也不静默写入其他书。这与 `docs/design/04-independent-author-core-research.md` 的“只迁移已确认的创作偏好”和 `docs/design/06-workbench-writing-and-review.md` 的两级编辑一致。

## 按类核对

### 1. 冷硬求生默认风格

源：`cc16457 / electron/default-style.ts`

> 【平台通用·冷硬求生文风】
> 1. 开篇第一句必须给“地名+具体地点+时间”三要素，不许从天气、声音、动作起手。
> 6. 系统公告与面板字段用【】包裹，叙述不包裹；固定面板只有属性/装备/道具/技能四类，合计≤8行/章，属性面板全章只出现一次。
> 16. 句长压到26字以内，≤12字短句占22%以上；段落1—5行。

同一文件还带有按字面匹配的禁用词/禁用句式清单。以上是具体书风与表达偏好，不是所有题材的共同底线。只有作者确认该书采用这套冷硬求生口吻时，才保存为该书风格档案或 `writingStyle`；否则保持待归属。

### 2. 第一章“全城公告→散点投放”

源：`cc16457 / src/services/prompt-templates.ts`

> 按普通求生文开局——现实世界最后三分钟 → 全城公告 → 散点投放 → 坠落与落地 → 检查随身装备 → 属性面板两行 → 找水/找火/第一夜 → 钩子。
> 投放是散点撒落，每个落点单独随机，落地周围没有人。

这是某类求生书的固定开篇与投放机制，不应覆盖其他书的开场方式。只有本书章纲、世界设定或作者指令明确采用该机制时，才写进该书第一章安排或本书规则。

### 3. 等级、试炼门与装备命名

源：`cc16457 / src/services/prompt-templates.ts`

> 人物实力写「未入流 / F 阶 / E 阶 / D 阶 / C 阶 / B 阶 / A 阶 / S 阶」；试炼门写「一级 / 二级 / 三级」；装备用品阶「T1–T7」。不写颜色门、颜色装备、卡牌等阶。
> 试炼门没有准入、报名、审批、名单、配额、刷卡、投候室；走到门口推门即进，越级只警告一次。

“F–S 阶、一级至三级门、T1–T7”是一套书的命名表，不是平台术语。只有本书世界设定或规则区明确采用这套表时才能录入；其他书可以保留自己的境界、门级和装备品阶。旧模板把颜色门等列为违规，也只能在确认属于该书后作为该书对照项。

### 4. 固定面板与频道

源：`cc16457 / src/services/prompt-templates.ts`、`src/services/style-scan.ts`

> 固定面板只有四类——属性（两行：姓名/等阶、四维）、装备（≤4 行：主手/护具/背包）、道具信息（≤3 行，一次一件）、技能（≤3 行，一次一个）；合计 ≤8 行/章。
> 本书没有好友、区域、世界、队伍频道，也没有聊天面板。

`style-scan.ts` 的 `scanPanelLayering()` 仍硬编码“合计 ≤8 行/章、属性面板 ≤2 次、连续字段卡 ≤3 行”。这些数字来自旧书体例，扫描命中只能作为审阅证据，不能直接当作平台硬法。确认某书采用该面板制度后，再把完整口径录入本书规则区。

### 5. 属性账与 1/4 铁律

源：`cc16457 / src/services/prompt-templates.ts`；当前兼容检查见 `src/services/workflows/commands/directory.command.ts`

> 每章必须输出 userGuidance，其中【属性账】的「进」必须等于上一章的「出」；无属性变化的章节写「进=出，得=0」，不得省略。
> 月供抽取与破障代价只允许「心识」为负，且必须在“得”里注明“月供抽取”或“破障代价”；体魄/力量/敏捷不得为负。
> 七阶只看最高单项与 1/4 铁律是否成立？

源码只提供了这些检查句和“心识/体魄/力量/敏捷”四维名称，没有给出 1/4 铁律的完整定义、适用范围和例外，不能据此反推规则。只有本书规则区有明确公式与例外，并由作者确认时，才录入该书。当前 `usesLegacyLedger` 只在该书文本同时出现“1/4 铁律”和四维顺序时启用属性账兼容路径；这是文本触发，不等于归属确认。

### 6. 试炼与系统边界

源：`cc16457 / src/services/prompt-templates.ts`

> 门是否野外随机刷新、存在 3–7 天？系统是否只给门等级/类型/时限/奖励类别，而没有给坐标？越级进门是否只警告、不阻止？
> 落地只显示属性面板两行，不给任务、不给目标、不给坐标；第一章系统最多出现一次。前三个月系统不发任务、不给门和交易站位置。

随机刷新、3–7 天、三个月不发任务、系统不给坐标等，都是旧书世界机制。确认属于该书后，应进入本书设定或规则；不能作为平台对所有系统的默认限制。

### 7. 其余同源硬指标

同源模板还写有伤口提及 ≤2 次、疼痛词 ≤2 处、精确数值 ≤3 处、短句占比、对话占比、系统提示次数等配额。它们与上述类别一样，应按条目逐项归属，不能因为同处一段就整段迁入平台或其他书。

## 当前解绑与保留方式

- **旧自动种子档案**：当前 `electron/database.ts` 的 `archiveLegacyStyleProfile()` 不再为新项目插入默认风格。仅当档案的名称、规则和提示与旧种子完全一致时，才改名为 `旧版预设·冷硬求生（待归属）` 并设为 `is_active = 0`；已编辑档案不改动。作者可在原书明确启用留存档案。
- **原始全局 JSON**：当前 `getLegacyGlobalPrompt()` 对未显式发布且含明确旧书痕迹的全局覆盖作待归属判定。旧 JSON 留在 `F:\MoShu\config/prompts/<key>.json` 供审阅，发布同名新模板前原样归档到 `<key>.pending-assignment`。待归属版本停用，可从模板设置保存到对应作品。
- **目录兼容检查**：`usesLegacyLedger` 和属性账校验只在书内文本命中旧特征时运行，属于旧书兼容路径，不是新书默认。若该书没有明确规则，不应启用。
- **风格扫描器**：面板、句长等旧阈值只在本书显式启用留存预设时运行。平台基础保留重复套话的提示，本书禁词独立配置。

## 精确查看原文

以下命令直接读取基线提交中的全量原文。PowerShell 中先设置：

```powershell
$sha = 'cc16457acd9bf313576b55a0fb44428a14f0f5c3'
```

```powershell
git --no-pager show "${sha}:src/services/prompt-templates.ts"
git --no-pager show "${sha}:electron/default-style.ts"
git --no-pager show "${sha}:electron/database.ts"
git --no-pager show "${sha}:src/services/workflows/commands/directory.command.ts"
git --no-pager show "${sha}:src/services/style-scan.ts"
```

按关键词定位：

```powershell
git --no-pager show "${sha}:src/services/prompt-templates.ts" | rg -n -C 4 "1/4|全城公告|等阶写法|面板与装备|试炼门"
git --no-pager show "${sha}:electron/default-style.ts" | rg -n -C 4 "冷硬求生|面板|句长"
```

按基线行号截取关键段：

```powershell
git --no-pager show "${sha}:src/services/prompt-templates.ts" | Select-Object -Skip 1164 -First 20
git --no-pager show "${sha}:src/services/prompt-templates.ts" | Select-Object -Skip 1735 -First 10
git --no-pager show "${sha}:electron/default-style.ts" | Select-Object -Skip 24 -First 19
git --no-pager show "${sha}:src/services/style-scan.ts" | Select-Object -Skip 547 -First 55
```
