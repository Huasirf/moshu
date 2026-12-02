# 作者连接器协议

在「人格作者 → 权限与控制 → 连接与账号 → 连接器」配置扩展地址、连接令牌和受众标识。桥接群聊时选择一个墨枢群房，同一个连接器只属于一个受众。连接器服务使用 HTTPS 公网端点，或者使用本机的 `http://127.0.0.1:<端口>/<路径>`。连接令牌为 16 至 160 个字母、数字或 `._~+-` 字符。

墨枢向所填地址发送 HTTP POST。请求头包含 `Content-Type: application/json` 和 `Authorization: Bearer <令牌>`。扩展在处理请求前验证令牌和受众。成功处理返回 HTTP 200 与 JSON，请求和响应内的 `protocol` 固定为 1，`audience` 使用配置的同一个标识。端点有 15 秒总时限和 48 KB 响应上限。

## 探测

```json
{"protocol":1,"action":"probe","audience":"fiction-club"}
```

```json
{"protocol":1,"status":"ok","audience":"fiction-club"}
```

## 读取消息

```json
{"protocol":1,"action":"receive","audience":"fiction-club","after":"event-previous"}
```

```json
{
  "protocol": 1,
  "status": "ok",
  "audience": "fiction-club",
  "cursor": "event-001",
  "entries": [
    {
      "id": "event-001",
      "senderId": "reader-42",
      "senderName": "小林",
      "at": 1795694400000,
      "text": "这个角色为什么要先去车站？"
    }
  ]
}
```

首次读取省略 `after`。每次响应最多返回 30 条消息。没有更多消息时返回空的 `entries`。提供 `cursor` 时，墨枢在验证并写完这批消息后保存它。为同一事件返回稳定的 `id`，同一发言人使用稳定的 `senderId`。`at` 为 Unix 毫秒时间。群房会保留发言来源，只有同一连接器和事件 ID 的首次写入会生成群消息。

## 送达消息

```json
{
  "protocol": 1,
  "action": "deliver",
  "audience": "fiction-club",
  "id": "group:reply-001",
  "text": "她需要先确认最后一班车的时间。"
}
```

```json
{"protocol":1,"status":"delivered","audience":"fiction-club","id":"remote-reply-001"}
```

用户需要核对并确认此次正文、服务地址和受众。绑定群房的连接器只能发送这个群房里的作者回复。扩展按请求内的 `id` 幂等处理，在接收端确认送达后才回复 `delivered`。接收端拒绝时返回 `status: "rejected"`。连接超时、响应无效或程序在送达期间退出时，墨枢保留「送达未确认」记录，等待用户通过目标受众核实状态。
