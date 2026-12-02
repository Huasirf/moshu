# 来源收集与人工入选笔记

`read.mjs` 是独立于写稿服务的本地小工具：只记录用户主动给出的来源和用户亲手写下的笔记，不调用模型、不登录、不读取 Cookies/API key，也不会自动写回正在使用的人格或书库。

## 采集

```powershell
node author-core/read.mjs collect --url https://example.com/article --out receipt.json
node author-core/read.mjs collect --file .\自有或授权素材.txt --out receipt.json
node author-core/read.mjs collect --url https://www.bilibili.com/video/BV1xx411c7mD `
  --transcript .\已授权字幕.vtt --out receipt.json
```

- 普通网页：记录最终请求 URL、公开标题和从 HTML 可见正文截取的短证据；去除 `script/style` 等，不执行页面。
- B站：只调公开接口读取标题、简介及分P名；不宣称播放过音画，也不宣称取得字幕、弹幕或评论。接口限制会记录为失败/缺口。
- 本地文件：接受 `.txt`、`.srt`、`.vtt`。B站网络失败时，单独给出的授权字幕仍会作为第二个来源收录。
- 输出文件必须不存在；成功写入后不会再覆盖。

收据中的每个 `source` 包含 `source`、`originalUrl`、`requestedFinalUrl`、`localFileName`、`retrievedAt`、`coverage.read`、`coverage.unread`、`evidence`、`gaps` 与 `error`。`status` 为 `ok`、`partial` 或 `failed`；短证据最长 600 字符。

示例（节选）：

```json
{
  "format": "moshu-reading-receipt",
  "version": 1,
  "sources": [
    {
      "id": "source-1",
      "kind": "bilibili",
      "status": "partial",
      "source": "https://www.bilibili.com/video/BV1xx411c7mD",
      "requestedFinalUrl": "https://api.bilibili.com/x/web-interface/view?bvid=BV1xx411c7mD",
      "retrievedAt": "2026-11-21T08:00:00.000Z",
      "coverage": { "read": ["公开标题"], "unread": ["音视频内容（未播放、未观看）"] },
      "evidence": [{ "locator": "title", "text": "公开标题" }],
      "gaps": ["公开简介为空或未返回。"],
      "error": null
    }
  ]
}
```

## 人工入选

只有用户明确提供的原创观察或技法才会进入人格：

```powershell
node author-core/read.mjs promote --receipt receipt.json `
  --note "我自己的观察：人物越心虚，越会先责怪别人。" `
  --kind observation --profile old.json --out new.json
```

- `--kind observation` 追加到 `lifeObservations`；`technique` 追加到 `writingTechniques`。
- 只保留 `authorName`、`persona`、`lifeObservations`、`writingTechniques` 四个字段，其余原有内容不变。
- `new.json` 必须是全新路径；输入 profile 与原始收据均不改动。命令输出会给出收据 SHA-256 与来源 ID，保留原始 `receipt.json` 即可追溯。
- 采集到的网页、字幕或书稿原文不会自动进入 profile；`promote` 只写入 `--note` 的文本。

## 边界

- 仅 HTTPS、默认端口 443、公网域名或公网 IP；拒绝 URL 凭据、环回、内网、link-local、mapped IPv6、metadata 地址及混合公私网解析结果。每一跳重新解析并校验，随后把校验过的地址钉给 `https.request`；重定向最多 5 次。
- 单个响应最多 2 MiB、总请求时限 15 秒；本地文件最多 8 MiB。无请求体、无 Cookies、无认证头。
- 网页只做静态 HTML 提取；动态渲染、登录墙、音视频与未提供字幕会明确标为未读或缺口。
- 测试全部使用注入的 `transport`/`lookup` 和合成文本，不访问真实网络：

```powershell
node --test author-core/read.test.mjs
```
