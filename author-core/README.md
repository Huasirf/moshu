# 独立人格作者服务

`author-core` 是墨枢可选的本机写手，适合用一份固定的人格配置试写正文，或把同一写手接到其他本机客户端。桌面应用的人格作者工作台另外维护作者对话、学习、阅历与记忆。[返回墨枢](../README.md)

## 启动和连接

需要 Node.js 22 或更新版本，以及一个可用的 OpenAI 兼容模型。服务默认连接本机 Ollama 的 `http://127.0.0.1:11434/v1`。

```powershell
$env:MOSHU_AUTHOR_MODEL = "你的模型名"
node author-core/server.mjs
```

从仓库根目录运行后，进入墨枢的「小说配置 → 作者核心」，选择「人格作者（本机服务）」，连接 `http://127.0.0.1:43117`，检查能力并保存。之后可以按章节蓝图起草，在草稿箱查看写手来源和版本。

## 配置人格快照

可以复制示例人格文件再编辑。配置由作者名、人格说明、原创生活观察和原创写作技法组成。[人格 JSON 示例](profile.example.json)

| 环境变量 | 配置 |
| --- | --- |
| `MOSHU_AUTHOR_MODEL` | 必填。模型提供方要求的模型 ID。 |
| `MOSHU_AUTHOR_BASE_URL` | 默认 `http://127.0.0.1:11434/v1`。支持 HTTP 或 HTTPS，可以指定完整的 `/chat/completions` 端点。 |
| `MOSHU_AUTHOR_API_KEY` | 可选。配置的上游需要授权时提供。 |
| `MOSHU_AUTHOR_PROFILE` | 默认指向随服务提供的 `profile.example.json`。自定义相对路径按启动目录解析。 |
| `MOSHU_AUTHOR_PORT` | 默认 `43117`。 |

人格文件使用 UTF-8 JSON，仅接收以下字段。

| 字段 | 类型和长度 |
| --- | --- |
| `authorName` | 非空字符串，最多 120 字符。 |
| `persona` | 非空字符串，最多 8,000 字符。 |
| `lifeObservations` | 1 至 32 条，每条最多 1,500 字符。 |
| `writingTechniques` | 1 至 32 条，每条最多 1,500 字符。 |

文件上限为 256 KiB。服务启动时读取并冻结配置。人格、模型或上游地址发生变化时，重启服务并在客户端重新读取能力。快照 ID 是由这些值生成的 SHA-256，密钥与快照无关。独立服务在内存中处理单次请求，结束后丢弃请求上下文。上游模型会收到本次的文本，保留策略由上游服务决定。

## 本机接口

服务监听 `127.0.0.1`，供同机可信进程调用。

| 接口 | 用途 |
| --- | --- |
| `GET /v1/capabilities` | 返回 `protocolVersion`、`capabilities`、`snapshotId`、`authorName` 和 `model`。正文能力为 `write.prose`。 |
| `POST /v1/draft` | 使用当前快照生成正文。请求类型为 `application/json`，成功时返回 `snapshotId`、`text` 和 `model`。 |

下面是生成正文的请求。

```json
{
  "protocolVersion": 1,
  "snapshotId": "<从能力接口取得>",
  "system": "平台的作品设定、视角和披露范围",
  "prompt": "当前写作任务",
  "maxTokens": 1200
}
```

可选 `maxTokens` 接收 1 至 32,768。上游收到三条消息，依次为平台原始 `system`、固定人格说明、原始 `prompt`。人格说明要求遵守本书事实、视角、披露及篇幅约束。调用方可以把生成结果保存到自己的项目中。

服务会校验回环来源与 Host，拒绝带 Origin 的请求，限制请求为 1 MiB、上游响应为 4 MiB。客户端断开时会中止上游调用。快照不匹配返回 `409`，上游不可用返回 `502`，上游超时返回 `504`。错误响应包含 `error.code` 和 `error.message`。

## 比较两种写手

在同一本书用相同模型、章纲、视角、可用素材和文风生成两版。记录每版的写手来源后，将正文复制为 UTF-8 文本，再生成匿名评阅文件夹。

```powershell
node author-core/blind.mjs 标准稿.txt 人格稿.txt
```

可以按章纲完成度、视角、因果、人物声音和改到可用所需的时间评阅。将 `A.txt` 和 `B.txt` 交给评阅者，保留 `解盲.json` 直到评阅结束。多题对照可以使用 `blind-batch.mjs`。

阅读工具可以登记网页、B 站公开资料或本地字幕，再将人工选出的原创观察写入新的人格文件。[阅读与人工选取](READING.md)

## 测试与来源

```bash
node --test author-core/server.test.mjs author-core/read.test.mjs author-core/blind-batch.test.mjs
```

测试使用本机假上游校验快照、消息顺序、请求隔离、阅读来源和样稿打包。独立快照与身份设计参考了 dsh-fish。[dsh-fish](https://github.com/ssamurias/dsh-fish)
