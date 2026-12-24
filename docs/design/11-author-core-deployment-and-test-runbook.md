# 墨枢人格作者第二轮部署与测试手册

本手册给阶段 1 至阶段 6 的实现、测试和发布使用。阶段范围、插件选择、接口与本书归属以第二轮实施规格为准。[第二轮实施规格](09-author-core-implementation-spec.md) · [课程和评测](10-author-core-curriculum.md)

“现有”步骤可以在当前仓库执行。“待建”步骤在相应功能接入后验证，允许依照实施规格并行测试独立功能。

## 1. 测试边界与固定原则

### 1.1 三套环境

每次验证都标记环境名，禁止混用结果。

| 环境 | 用途 | 数据位置 | 允许访问外部服务 |
|---|---|---|---|
| `unit` | 纯函数、存储、迁移和协议测试 | Vitest 临时目录或测试夹具 | 不允许 |
| `desktop-isolated` | Electron 工作台和 IPC 回归 | 每个脚本独立的临时 `USERPROFILE`、`APPDATA`、`LOCALAPPDATA` | 只允许本地假模型 |
| `external-opt-in` | DeepSeek、网页、B 站和视觉媒体的人工验收 | 用户明确指定的测试目录和测试书 | 需要逐项开启并记录 |

`external-opt-in` 不得读取真实书稿，不得把真实书稿上传给外部模型。外部测试只用合成书、公开链接和已经取得使用权的短文本。API 密钥只写入墨枢现有加密模型配置或当前 PowerShell 会话，不写进仓库、日志、截图和测试夹具。

### 1.2 必须保留的证据

每次阶段验收建立一个目录，例如：

```powershell
$run = Join-Path $PWD (".test-output\author-core-" + (Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Force -Path $run | Out-Null
```

保存以下内容：提交号、Node、pnpm、Electron 版本、模型 profile 的非密钥摘要、测试命令、标准输出、失败截图、输入夹具摘要和结论。日志中只保存 `modelId`、端点主机和快照 ID。端点中的路径、查询参数、授权头和 API 密钥都要移除。

### 1.3 固定的测试书

阶段 1 到阶段 6 都使用三本合成书。

| 测试书 | 唯一事实 | 用途 |
|---|---|---|
| `A-渡口` | 阿芹把返程票留给弟弟，第一章只能让林岑看到她折票 | 视角、披露和章纲取材 |
| `B-钟楼` | 顾遥从未见过渡口，钟楼规则与 A 书完全不同 | 串书隔离、规则隔离和文风隔离 |
| `C-维修间` | 连续动作只有在修复电路时才有必要逐项描述 | 文风 A/B 和动作链反例 |

每本书至少有一个事件全貌、一个地点卡、一个物件卡、一个人物卡、一条硬规则、一个三拍章纲和一份 300 至 700 字正文。A 书的隐藏事实要在正文输入中省略，只有章纲规划和审稿上下文可以读取。

每个测试书使用稳定的合成 ID。另生成固定标记 `QA_A_FUTURE_03`、`QA_B_ONLY_RULE` 和 `QA_MEMORY_REVOKED`。把标记写进对应未来事实、B 书规则及待删除记忆，测试断言针对实际发给假模型的载荷及 SQLite 保留状态。不要以界面是否显示替代请求级核验。

### 1.4 文风固定基线

文风实验的标准版是当前平台已经调整过的标准模式。不得先改平台基础提示再比较人格作者。所有 A/B 运行固定模型、采样参数、章纲、素材版本、目标字数和随机种子或请求顺序。每个样本保留：

1. 原始标准稿。
2. 人格作者原始稿。
3. 一致性修整前的稿件。
4. 一致性修整后的稿件。
5. 最终采纳稿。

这样才能区分人格贡献和平台修整贡献。

## 2. 通用 Windows 部署流程

### 2.1 固定工具链

仓库当前使用 pnpm、Node 22 级别环境和 Electron 41。SQLite 测试必须通过 `scripts/run-tests.mjs`，不能直接用 Node 加载 `better-sqlite3`。

```powershell
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Set-Location F:\MoShu

node --version
pnpm --version
git rev-parse HEAD
```

CI 使用 pnpm 10。已有 pnpm 10 可以直接进入安装。需要同一版本时用当前终端的 Corepack 调用，避免影响日常启动环境。

```powershell
corepack pnpm@10 --version
corepack pnpm@10 install --frozen-lockfile
```

### 2.2 干净安装与构建

不要删除用户的 `F:\MoShu\config` 或任何真实书库。只在专用克隆目录或当前工作区的构建目录中清理依赖。

```powershell
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm run lint
node scripts/run-tests.mjs
node --test author-core/server.test.mjs author-core/read.test.mjs
pnpm exec vite build
```

现有仓库的 Electron ABI 测试结果以 `node scripts/run-tests.mjs` 为准。若先执行了 electron-builder，重新运行这条命令，确认原生模块仍与 Electron ABI 匹配。

### 2.3 本地开发启动

启动开发版前关闭同一测试 profile 的旧 Electron 进程。不要用真实用户 profile 驱动自动化。

```powershell
$qaHome = Join-Path $env:TEMP 'moshu-author-qa'
New-Item -ItemType Directory -Force -Path $qaHome | Out-Null
$env:USERPROFILE = $qaHome
$env:APPDATA = Join-Path $qaHome 'roaming'
$env:LOCALAPPDATA = Join-Path $qaHome 'local'
pnpm dev
```

自动化脚本应自行传 `--user-data-dir`，并在退出时关闭 Electron。不要从脚本中调用用户桌面的启动快捷方式。

### 2.4 Windows 打包

先完成类型、lint、SQLite 和人格核心测试，再打包。使用独立输出目录，避免覆盖正在检查的包。

```powershell
pnpm exec electron-builder --win dir --x64 `
  --config.directories.output=release\author-core-qa `
  --config.electronDist=node_modules\electron\dist `
  --config.npmRebuild=false `
  --config.win.signAndEditExecutable=false
```

验证包内资源和开发构建一致。

```powershell
Get-FileHash -Algorithm SHA256 dist\index.html
Get-FileHash -Algorithm SHA256 release\author-core-qa\win-unpacked\resources\app\dist\index.html
```

Windows 包当前没有签名。交付时明确标记为本地未签名目录包。安装包或 portable 包只在阶段 6 通过后生成。

当前项目已有 Playwright。人格作者端到端用例位于 `tests/desktop/author-core-check.cjs`。它启动独立 Electron、合成模型和测试书，检查独立模型绑定、私聊、参考、课程、记忆发布、版本撤销与隔离。另外可以复用上一轮的本机脚本检查书稿工作台，干净检出可能没有这些忽略的文件。新版「写作核心」与「本书设置」的导航验收以新脚本为准。

```powershell
$env:MOSHU_QA_PACKAGED = (Resolve-Path -LiteralPath 'release/author-core-qa/win-unpacked/墨枢.exe').Path
node tests/desktop/author-core-check.cjs
if ($LASTEXITCODE -ne 0) { throw '人格作者桌面回归失败' }
foreach ($check in @('desktop-check','agent-thread-check','inspector-desktop','shell-v2-check')) {
  $checkPath = Join-Path '.test-output' ($check + '.cjs')
  if (Test-Path -LiteralPath $checkPath) {
    node $checkPath
    if ($LASTEXITCODE -ne 0) { throw "桌面回归失败：$check" }
  } else {
    Write-Output "未执行既有本机脚本 $check"
  }
}
```

新脚本用 Playwright 的 `_electron.launch` 和独立临时目录。节点 HTTP 假模型绑定 `127.0.0.1` 的空闲端口，覆盖项目实际使用的模型枚举、聊天流式请求、工具返回和结构化补丁。为每个用例固定输出。把切书、停止、断线和底稿变更安排在可控制的挂起点，收到相应 IPC 回执后再放行假模型响应。由脚本写出 mock 请求摘要及断言结果。

### 2.5 启动打包版并保持配置隔离

MoShu 的全局配置目录固定在 MoShu 根目录下的 `config`（书库为 `books`），不再跟随 `os.homedir()`；设置环境变量 `MOSHU_ROOT` 可以整体切换到隔离的测试根目录。验收打包版前先在同一 PowerShell 窗口设置测试根目录，不能从资源管理器直接双击后再尝试清理它的配置。

```powershell
$qaHome = Join-Path $env:TEMP ('moshu-author-packaged-qa-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $qaHome | Out-Null
$env:MOSHU_ROOT = $qaHome
$env:USERPROFILE = $qaHome
$env:APPDATA = Join-Path $qaHome 'roaming'
$env:LOCALAPPDATA = Join-Path $qaHome 'local'
$qaExe = (Resolve-Path '.\release\author-core-qa\win-unpacked\墨枢.exe').Path
& $qaExe ("--user-data-dir=" + (Join-Path $qaHome 'browser'))
```

关闭应用后检查 `$qaHome\config`，确认生成的配置、人格会话和测试模型都在隔离目录。测试产物留在此次测试目录，供回看失败和确认回滚。

每个自动化实例显式传 `--user-data-dir` 到同一测试根下的 `browser` 目录，退出时关闭由本轮启动的 Electron 实例。并行验证时给构建输出和隔离 profile 加运行 ID。首条 IPC 查询 `config:get-moshu-home`，断言解析后等于当前测试根下的 `config`，通过后再创建测试书或写模型配置。

### 2.6 独立作者服务的临时部署

这是当前兼容模式，阶段 2 的平台内置服务完成后只保留作迁移和回归工具。人格配置必须是测试副本，服务只监听 `127.0.0.1`。

```powershell
$env:MOSHU_AUTHOR_MODEL = 'deepseek-test-model'
$env:MOSHU_AUTHOR_BASE_URL = 'http://127.0.0.1:43118/v1'
$env:MOSHU_AUTHOR_API_KEY = '仅当前会话的假密钥'
$env:MOSHU_AUTHOR_PROFILE = (Resolve-Path .\author-core\profile.example.json).Path
$env:MOSHU_AUTHOR_PORT = '43117'
node .\author-core\server.mjs
```

真实 DeepSeek 验收必须优先在墨枢 API 配置页建立模型 profile，然后把人格核心角色绑定到该 `modelId`。只有兼容服务迁移测试才使用 `MOSHU_AUTHOR_*`。服务启动后检查 `/v1/capabilities`，确认只返回作者名、模型名、协议和快照 ID，不返回密钥、提示词或正文。

```powershell
Invoke-RestMethod 'http://127.0.0.1:43117/v1/capabilities'
```

## 3. 阶段 1 · 作用域、基线与迁移

### 3.1 现有检查

先完成基础回归，再创建三本测试书。

```powershell
pnpm run typecheck
pnpm run lint
node scripts/run-tests.mjs electron/__tests__
node scripts/run-tests.mjs src/services/__tests__
```

记录当前平台模板、平台附加条文、书内 `writingStyle`、书内 `reviewGuidance`、规则库和人格绑定的来源。对每本书保存导出前摘要，不保存任何真实书稿正文。

### 3.2 待建功能验收

1. 「写作核心」无书可打开，进入全局标准模式和人格作者页。
2. 打开 A 书后只能进入 A 书设置。修改 A 书文风，B 书配置和平台基础不变。
3. 平台条文发布前显示本书专名、数字公式、角色名和世界设定疑似项。归属不明的“1/4 铁律”不得自动发布到平台。
4. 导入旧配置采用加法迁移。迁移前备份，迁移后再次打开和再次迁移都不丢字段。
5. 每条提示展示平台、本书、本次任务三层来源。最终发送前可以展开实际渲染结果。

### 3.3 失败回滚

迁移失败时关闭应用，保留失败日志和迁移前数据库副本，恢复副本后再次启动。禁止手工删除列或重建表。只允许通过项目数据库备份和已有恢复入口回滚。修复后用同一个副本连续跑两次迁移，第二次必须是幂等成功。

## 4. 阶段 2 · 内置人格作者与专属对话

### 4.1 现有兼容验证

在临时 profile 中运行人格服务测试。

```powershell
node --test author-core/server.test.mjs author-core/read.test.mjs
```

验证能力查询、快照不含密钥、无效快照拒绝、上游错误通用化、请求取消和输出字段白名单。标准模式在未配置人格核心模型时仍应能打开和使用。

### 4.2 待建验收

1. API 设置新增“人格核心模型”角色。它引用已有模型 profile，不复制 API 密钥文件。
2. 人格作者页在没有打开任何书时可用。私聊、章节任务和标准模式三种会话使用不同的接收方和存储标识。
3. 对话支持发送、流式或分段进度、停止、失败重试、重启恢复和请求幂等。
4. 插件页显示每个插件的版本、依赖、可用状态、最近一次成功、最近一次失败和失败原因。
5. 人格作者服务关闭时，标准模式仍可写稿。人格服务恢复后，原任务不能偷偷换快照。

### 4.3 手动验收脚本

用测试书 A 创建一个章节任务，再在无书状态打开人格私聊。分别发送“阅读一条公开材料”和“按 A 书第一章试写”。检查两条任务的会话 ID、书 ID、作者快照 ID 和引用列表。点击停止后确认没有候选稿写入。重启应用后确认已完成任务可读，运行中的任务显示中断并可重试。

## 5. 阶段 3 · 记忆、插件与培养

### 5.1 记忆分层的验收数据

为作者建立以下五条带来源的测试记忆。

| 记忆 | 范围 | 预期 |
|---|---|---|
| 练习反馈“让停顿承接选择” | 作者长期 | 新题可以召回，但必须显示来源和适用条件 |
| A 书弟弟身份 | A 书 | B 书和无书私聊不能召回 |
| B 书钟楼规则 | B 书 | A 书不能召回 |
| “指腹”在维修场景可用 | C 书或指定练习 | 只能在明确职业语境和动作需要时作为候选 |
| 已删除的观点 | 原范围 | 删除后新检索不能返回，旧快照标记不可用于新稿 |

每条记忆必须有 `memoryId`、作者 ID、书 ID 或作用域、来源 ID、证据类型、创建时间、有效状态、版本和删除时间。原始事件、归纳经验和发布快照分开保存。

### 5.2 插件迁移顺序

第一批只迁移低耦合、可单测的能力。

1. 素材契约，保留来源、原文、事实/观点/虚构分类和长度限制。
2. 记忆检索，借用 dsh-fish 的查询、时间筛选和场景分桶思路，改成作者 ID 与书作用域。
3. 工具注册表，把“已注册”和“当前可调用”分开，显示状态。
4. 网页和 B 站文字阅读，复用墨枢已有安全阅读链路。只取得简介时不能显示“看完视频”。
5. 抽帧、字幕和主动浏览作为可选插件。必须显示 ffmpeg、字幕、视觉模型和网络失败原因。

不得整包移植 dsh-fish 的主人身份、鱼的成长阶段、本机账户库或后台浏览进程。上游固定提交为 `286d22f4451a2d9710ab58858cea4910ad577de9`，迁移时保留 MIT、版权和第三方说明。

### 5.3 记忆删除与索引回归

对 A 书唯一人物名执行一次作者检索，确认命中。然后停用记忆，再检索，预期结果为空并显示停用原因。执行删除后检查：

- 原始记忆表无当前可用记录。
- 向量或全文索引不再返回该记忆。
- 已发布快照保留旧凭证，但被标记为不可用于新生成。
- 新建的 B 书任务和无书人格私聊均不能命中 A 书内容。
- 删除动作有审计记录，不能静默失败。

任何一步失败都回滚删除事务，先恢复原记忆和索引，再修复实现。禁止只删除 UI 行而留下检索索引。

### 5.4 培养回归

固定流程为“交代任务 → 阅读或试写 → 指定句子反馈 → 归纳有条件经验 → 陌生题复写 → 发布或丢弃”。每步保存输入、输出、引用、使用的记忆和作者版本。培养中的经验不得自动进入已发布作者。用户明确选择后才进入作者版本。

## 6. 阶段 4 · 章纲、素材和参考通道

### 6.1 参考通道顺序

沿主规格检查实际投递顺序。先给平台职责和表达基础，再给本书设定、规则和可确认前情，之后给本章章纲、披露范围、视角和本次指令。本书文风、已发布人格和按范围选出的技法附在后面。引用和事实都保留版本。

其他书的梗通过用户采纳的抽象机制进入本书，现实来源通过已采纳的观察或虚构设定进入。测试记录出处、使用范围和实际读取覆盖。

### 6.2 待建验收

给 A 书章纲放入“返程票留给弟弟”的隐藏事件，正文节拍只允许“林岑看到折票”。确认规划器可读全貌，正文请求没有弟弟身份。把同一章纲交给标准写手和人格写手，比较事件顺序、物件去向、披露时点和语言差异。

资料缺失时，作者应返回“缺少哪张卡或哪条摘录”，不得用其他书或长期作者记忆补成事实。每份候选稿能查看真实投递的引用 ID、版本和披露过滤结果。

## 7. 阶段 5 · 正文操作、文风和审稿

### 7.1 文风 A/B 设计

以当前标准模式为基线，先只做可读性实验，不把“更文学”当默认目标。用 C 书的维修场景和 A 书的渡口场景各生成五组：

1. 当前平台标准提示。
2. 标准提示加常用称谓和场景词池。
3. 标准提示加节拍的“变化、阻力、选择”字段。
4. 标准提示加“复杂词只在人物或职业确实需要时使用”的轻规则。
5. 2、3、4 的有效部分合并。

每组至少生成三次，打散评阅顺序。记录术语是否好懂、动作是否连贯、细节是否有作用、人物声音、误删必要信息和人工修改分钟数。`去程联`、`返程联`、`指腹`等不能机械禁用。正式票务或维修语境需要时应保留。

### 7.2 正文操作验收

在 A 书同一底稿上依次完成选段扩写、前插、后插、补足到目标字数、整章起草和两章批量起草。每个操作都必须生成候选版本，显示差异、模型、作者快照、章纲、引用和审稿状态。采纳和撤回使用原有事务和版本冲突保护。

运行中修改底稿后，候选不能静默覆盖新底稿。批量任务停止后，已完成章保留，未完成章可从稳定检查点重试。

### 7.3 两层审稿验收

平台层检查因果、时间、位置、人物状态、物件转移、视角、披露、引用证据和可计算的重复表达。本书层检查本书规则、人物称谓、语域、例外和本书作者指定风格。审稿发现必须带来源层级和正文定位。资料不足显示“未核查”，不能生成肯定结论。

## 8. 阶段 6 · 外部服务、盲读和发布

### 8.1 DeepSeek 连接测试

先在墨枢 API 配置页建立单独的 DeepSeek profile，再测试模型列表和一次短响应。测试记录模型 ID、端点主机、时间、响应状态、耗时、输入输出 token 和快照 ID。密钥只保存在加密模型库中。

失败分类至少包括 DNS 或网络失败、鉴权失败、模型不存在、限流、超时、无效 JSON 和内容过滤。每类都要有可重试或明确停止的界面状态。

### 8.2 网页和 B 站人工验收

使用公开且稳定的短页面和公开 B 站视频。每次只验证一个能力。

| 场景 | 必须记录 | 不得宣称 |
|---|---|---|
| 网页标题和正文短证据 | URL、最终 URL、读取字数、证据片段和失败原因 | 未读取的页面内容 |
| B 站仅简介 | BV 号、标题、简介、分 P 信息和覆盖范围 | 看过画面、听过音频或取得字幕 |
| B 站字幕 | 字幕来源、分 P、时间段、缺口和授权状态 | 没有取得的完整字幕 |
| B 站抽帧 | 帧时间点、帧数、视觉模型、失败帧和 ffmpeg 版本 | 看完视频或理解未抽取的片段 |

网络、字幕和抽帧失败时保留结构化失败记录，作者仍可以继续普通对话。不要把账号互动、点赞、评论或对外发布接入正文取材流程。

Envoy 适配先用固定的 `envoy.read/1` 夹具验证完整文本、部分覆盖、`needs_host` 和错误四种结果。实机验证时，由测试者在隔离环境配置固定版本的 `envoy`，先运行 `envoy doctor --json` 查看可用媒体能力，再在墨枢为插件配置 stdio 命令 `envoy mcp`。打开插件页探测工具，先读公开网页，再分别测 B 站短视频、无字幕或不可达链接。缺可执行文件、缺媒体组件和读取失败各自保留原因。结果作为可选适配器的独立验收记录。[安装与运行时说明](https://github.com/regrevia/Envoy/blob/7b49ebffb86556739bcfebdcc9325aead9bcbc95/integrations/dsh/README.md) · [读协议](https://github.com/regrevia/Envoy/blob/7b49ebffb86556739bcfebdcc9325aead9bcbc95/integrations/dsh/envoy-dsh/skill/references/protocol.md)

### 8.3 盲读验收

准备 12 个未参与培养的场景，覆盖对白、动作、心理、环境、转折和专业叙述。比较标准稿、静态人格稿和培养后人格稿。使用现有 `author-core/blind.mjs` 为每对候选随机生成 A/B 标签。

```powershell
node author-core/blind.mjs .\标准稿.txt .\人格稿.txt $run
```

评阅表至少包含日常可读性、人物声音、思想是否通过选择呈现、情节因果、章纲覆盖、视角越界、术语易懂度和人工改稿分钟数。建议的试点门槛为培养后人格在 12 题中至少 8 题优于静态人格，与用户偏好的原标准稿直接盲比时至少 8 题持平或更好，严重事实和披露错误零新增，人工改稿中位时间没有上升。由用户决定是否采纳每个快照。另检查两道专门保留正式词、自然停顿或人物有根据猜错的反例。

盲评表固定列 `caseId, anonymousLabel, readability0to2, voice0to2, plot0to2, factErrors, disclosureErrors, editMinutes, preferred, comment`。同一评者在解盲前提交偏好。配对记录保留输入摘要、原标准稿、匿名标签映射和快照，模型无法固定 seed 时每组独立重复同样次数，记录请求配置和顺序。将声明的阈值与实际数值写入阶段 6 报告。

### 8.4 发布前清单

- 六阶段需要的自动测试和人工记录都已归档。
- 迁移在备份副本上完成，并可恢复。
- A、B、C 三本测试书串库用例全部通过。
- 删除记忆后全文索引不再返回。若启动了可选检索后端，对该后端执行同一用例。
- 标准模式未配置人格模型时仍能运行。
- 人格模式每次正文都能追溯作者版本和提示版本。
- 文风 A/B 结果保留原稿和审后稿。
- 外部服务证据覆盖与失败状态准确显示。
- 生产包与 `dist` 的哈希一致。
- 未签名 Windows 包和回滚包都已标记。

## 9. 失败处理、并发和回滚

### 9.1 任务状态

人格作业包含 `queued`、`running`、`waiting_input`、`cancelling`、`completed`、`failed`、`cancelled`、`interrupted`。每项保存 `requestId`、作者版本、模型 profile、书 ID、底稿版本和最后成功检查点。杀进程再启动时，未终结运行转为 `interrupted`。用相同 `requestId` 重放可查原作业，恢复动作单独测试模型用量和候选写入次数。

### 9.2 并发规则

首版同一人格作者的作业串行，书稿使用已有队列。测试重复提交、两个底稿竞争、正在运行时切书、一个任务停止后下一项接续。正文写回使用底稿版本 CAS。以切书后的真实 SQLite 内容和任务回执判断作用范围。后续多作者并行时沿用这组用例。

### 9.3 回滚顺序

1. 停止新任务，等待 `cancelling` 变成 `cancelled` 或 `failed`。
2. 保留任务事件、上游请求摘要和失败原因。
3. 删除未采纳候选，不删除底稿和历史版本。
4. 迁移问题从备份恢复。人格版本问题切回上一发布快照。
5. 记忆事务未提交时保持原状态。已提交的删除以记忆 ID 在备份恢复时重放，验证同一条目及派生索引没有被重新启用。先在隔离副本演练，再决定是否恢复。
6. 包部署问题运行上一个已验证的目录包，不覆盖用户数据目录。

回滚后重新跑阶段 1 的作用域检查和阶段 5 的正文事务检查。任何无法解释的跨书命中、正文覆盖或密钥泄露都阻止发布。

## 10. 交给 6.2 Sol 的执行任务卡

每次只分配一张任务卡，一个文件同时只交给一个执行者。执行者不得自行改变本手册的作用域、记忆删除语义、文风基线或回滚条件。

```text
目标：<一个可验收的阶段或子功能>
允许修改：<明确文件列表>
不得修改：真实书稿、用户配置、密钥、未授权模块
接口：<新增 IPC、表列或函数签名，旧接口不改>
固定夹具：A-渡口、B-钟楼、C-维修间
验收：<命令、测试、截图或结构化证据>
失败时：保留日志与差异，停止写回，不删除底稿
报告：改了什么、为什么、如何验证、未完成项和残留风险
```

### 推荐执行顺序

1. 先实现阶段 1 的作用域表、迁移和实际提示预览。
2. 再实现阶段 2 的人格模型绑定、私聊、停止和恢复。
3. 迁移记忆契约和检索纯函数，补索引删除与串书测试。
4. 接统一参考通道，再接整章、选段和补字。
5. 最后做文风 A/B、两层审稿、外部服务和盲读。
6. 通过所有阶段清单后，才制作 Windows 安装包和 portable 包。
