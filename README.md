<p align="center"><img src="public/logos/logo.png" alt="墨枢图标" width="88"></p>

# 墨枢 MoShu

**一个面向长篇小说创作的本地优先桌面工作台。** 管理同一本书的设定、角色、时间线、章纲和多个正文版本，从场景拆解一路做到起草、审稿和定稿。你可以自己写，也可以为一章选择标准写手或人格作者。

[English](README_EN.md) · [Русский](README_RU.md) · [发行页面](https://github.com/Huasirf/moshu/releases)

## 界面预览

以下图片来自墨枢桌面应用，使用虚构演示项目《潮汐邮局》。

### 写作工作台

在同一个页面阅读或编辑正文、切换章节、查看版本。在右侧打开本章资料，对照章纲、素材、规则或审稿报告，在底部把任务交给 AI。

![墨枢写作工作台，左侧是章节，中央是《潮汐邮局》正文，右侧是本章资料](docs/screenshots/writing-workbench.webp)

### 章节蓝图

先写清章节目标和关键事件，再把场景拆成节拍。每个节拍可以记录视角、读者此时能知道的行动和预计篇幅。素材卡可以保存事件全貌，写作时使用章纲为当前场景明确选出的摘录。

![《潮汐邮局》的章节蓝图和场景节拍](docs/screenshots/chapter-plan.webp)

### 人格作者

在写作核心中打开人格作者工作台。这里汇总作者对话、阅读、写作课程、作品和记忆，还可以检查作者活动以及配置联网和模型权限。

![墨枢人格作者工作台](docs/screenshots/author-studio.webp)

<details>
<summary>查看人格作者的写作练习</summary>

课程页把课内练习、迁移题、提交历史和反馈放在一起，可以按人物对白、文风等具体技法练习。

![人格作者写作课程的练习任务和反馈区](docs/screenshots/author-learning.webp)

</details>

## 从章纲到定稿

| 任务 | 墨枢中的操作 |
| --- | --- |
| 整理长篇资料 | 管理世界观、规则、人物、素材、时间线和伏笔。将当前章需要的条目集中在检查器，知识库支持全文和向量检索。 |
| 规划章节 | 记录本章目标、事件和悬念，再设置场景、视角和节拍。也可以先做剧情试演，比较方案后再调整章纲。 |
| 起草和改稿 | 按章纲起草一章或一组章节。可以选中一段做替换、前插或后插，也可以预览针对已有草稿的扩写。 |
| 审稿和采纳 | 查看连贯性、规则和文风等审稿意见。通过候选稿、修订预览和版本比较决定要采纳的内容，再定稿。 |

[创作工作流](docs/AUTHORING_WORKFLOWS.md) · [时间线与规则参考](docs/TIMELINE_RULES_GUIDE.md)

## 人格核心怎么参与写作

**标准写手**按当前作品的章纲、资料和文风起草。**内置人格作者**在同一套作品约束下，还可以使用已采纳的创作价值、技法和相关阅历。日常对话、学习与正式执笔可以指定模型。一本书可以固定作者快照，也能选择跟随同一培养分支的成长。人格草稿会记录写手来源和快照，便于在草稿箱对照版本。

从「写作核心 → 人格作者」配置作者，在「小说配置 → 作者核心」选择书稿使用的写手。想把人格配置保存为独立文件并单独运行，可以连接只提供正文写作接口的本机服务。

[独立人格作者服务](author-core/README.md) · [独立服务的阅读笔记](author-core/READING.md)

## 人格作者生成样章

两篇虚构短章由墨枢内置人格作者使用 Gemini（渠道模型 ID `gemini-3.8-flash`）生成。样章页保留重写后的模型原文，并附题面、重写要求和审阅意见。

**《修伞摊的认领单》**　修伞铺打烊前，一位姓许的女人来取父亲两年前留下的旧伞。 [阅读全文](docs/samples/gemini-persona-chapters.md#修伞摊的认领单)

> 女人松了口气，把叠好的三张五块钱从手帕里抽出来，一张一张排在玻璃面上，推到谭禾手边。

**《末班渡船》**　南岸邮局关门后，顾晚收到一封发往北岸的急件。要让信赶上末班船，她得签名并亲自押送。 [阅读全文](docs/samples/gemini-persona-chapters.md#末班渡船)

> 顾晚收回推信的手，钢笔尖在墨水瓶里蘸了一下。她扯过一张黄色的取件回执，笔尖压在纸面上划过，在经办人那一栏一笔一划签下“顾晚”，随后把信封收进随身绿帆布包，将盖了印的小纸片递到孩子手里：“拿好，别弄湿了。”

## 安装和开始

当前可从源码运行。安装包发布后可在墨枢发行页面获取。[GitHub Releases](https://github.com/Huasirf/moshu/releases)

```bash
git clone https://github.com/Huasirf/moshu.git
cd moshu
pnpm install --frozen-lockfile
pnpm dev
```

需要 **Node.js 22** 和 **pnpm 10**。使用 `pnpm build` 为本机平台打包，输出位于 `release/`。Windows 安装包的构建步骤见仓库指南。[Windows 打包说明](docs/build/windows-release-packaging.md)

1. 在左下角进入「设置 → 模型配置」，添加生成模型。按提供方填写模型 ID、服务地址和需要的 API Key。支持 OpenAI 兼容接口、Anthropic、Gemini 以及本机 Ollama。
2. 新建一本书或打开已有项目，在「章节蓝图」录入章纲，选择章节后开始写作。底部输入框也可以接收「按章纲起草第 3 到 5 章」一类任务。
3. 知识库可先用全文检索。需要向量检索时，在模型配置中单独添加嵌入模型。

书稿、设定和草稿版本保存在本机。使用外部模型或联网资料时，当前操作需要的内容会发给所配置的服务。模型凭证由使用者自行提供。

## 技术架构

| 层 | 实现 |
| --- | --- |
| 桌面壳与构建 | Electron 41、Vite 8、electron-builder。主进程负责项目文件、数据库和对外请求。 |
| 写作界面 | React 19、TypeScript、Zustand、CodeMirror 6、Tailwind CSS 4、Radix UI、i18next。 |
| 本地数据与检索 | better-sqlite3 管理项目、草稿和作者数据，LanceDB 用于向量索引。 |
| AI 和进程通信 | 渲染进程通过 preload 与类型化 IPC 调用主进程。模型适配、上下文组装、写作工作流以及 MCP 工具按各自入口接入。 |

```bash
pnpm typecheck
pnpm lint
node scripts/run-tests.mjs
node --test author-core/server.test.mjs author-core/read.test.mjs author-core/blind-batch.test.mjs
```

`scripts/run-tests.mjs` 会使用与应用一致的 Electron ABI 运行测试，适用于包含 SQLite 的用例。类型检查、Lint 和 CI 的配置见仓库工作流。[GitHub Actions](https://github.com/Huasirf/moshu/actions)

## 来源与许可

墨枢由 Huasirf 在 zhangzhuowei/vela 的基础上开发，原始项目由 heider-x 创建。各项目的代码版权归各自作者和贡献者所有。墨枢依据 GPL-3.0 发布。[原始 Vela](https://github.com/heider-x/vela) · [直接上游](https://github.com/zhangzhuowei/vela) · [GPL-3.0](LICENSE)

人格作者的住所插画来自大肥鱼项目，使用随素材附带的 MIT 许可。[素材许可](public/author-home/LICENSE.txt)

墨枢的问题和功能建议可以提交到本仓库。[GitHub Issues](https://github.com/Huasirf/moshu/issues)
