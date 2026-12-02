# 叙事一致性

这个模块为墨枢的写作和审稿流程提供已确立的故事事实。它从项目库整理角色状态、近期事件、伏笔、关键事实和前章衔接，再检查新正文中的时序、知识来源、关系、物品归属和场景变化。[返回墨枢](../../../README.md)

## 在写作流程中的位置

```mermaid
flowchart LR
    A["作品设定、正典与前文"] --> B["构建章节上下文"]
    B --> C["生成或修订"]
    C --> D["一致性检查"]
    D --> E["候选稿及审稿意见"]
    E --> F["章节定稿"]
    F --> G["提取并写回正典"]
    G --> A
```

- 起草和修订通过 `buildCanonContext` 读取相关记录。完整和紧凑的渲染入口可按工作流组织上下文，紧凑版本按场景和篇幅筛选内容。
- `validateChapter` 汇总地点、人物知识、时序、关系、物品与前章衔接问题。修订还可以用 `checkRewriteFactSafety` 核查关键事实。警告与修复建议由调用方在相应工作流展示。
- 章节定稿后，`extractAndWriteback` 将提取的事件、角色变化、剧情线、事实和章节摘要交给数据层。后续章节会从同一项目读取这些记录。

## 代码入口

| 文件 | 职责 |
| --- | --- |
| [index.ts](index.ts) 和 [types.ts](types.ts) | 服务入口、上下文、校验问题和正典数据类型。 |
| [canon-store.ts](canon-store.ts) | 通过 `db:canon-*` IPC 读写项目中的正典记录。 |
| [context-builder.ts](context-builder.ts) | 加载、筛选和渲染章节上下文。 |
| [validator.ts](validator.ts) 和 [auto-fix.ts](auto-fix.ts) | 核查正文并生成报告。辅助修复仅对受支持的高置信问题应用有限改动。 |
| [fact-extractor.ts](fact-extractor.ts) | 从已定稿正文提取结构化数据并交给正典存储层。 |
| [consistency-gate.service.ts](consistency-gate.service.ts) 和 [drift-monitor.service.ts](drift-monitor.service.ts) | 整理问题的严重程度，扫描多章逐渐积累的偏差。 |

SQLite 正典表由 Electron 数据层创建并迁移。`canon_timeline_events` 记录事件，`canon_character_state` 记录角色当前状态，`canon_plot_lines` 记录剧情线，`canon_facts` 记录事实，`canon_chapter_summaries` 记录章节摘要。[数据库](../../../electron/database.ts)

## 测试

在仓库根目录运行以下命令。

```bash
node scripts/run-tests.mjs src/services/narrative-consistency
```

用例覆盖合法转场、信息越权、关系与时序断裂、事实回退等场景。修改写回或上下文加载后，也应运行全套测试以检查起草、修订和定稿的调用路径。
