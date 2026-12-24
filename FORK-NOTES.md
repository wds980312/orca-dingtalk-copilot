# Fork 说明（相对上游 wds980312/orca-dingtalk-copilot）

本 Fork 分支：`feat/direct-chat-and-atomic-rules`，在完全兼容上游配置与行为的前提下增加 3 处增强。

## 1. 规则可选字段 `targetChatId`（直达指定 Orca Chat）

- 规则新增 `targetChatId?: string`（默认 `''`），仅 `mode === 'exec'` 时允许非空，否则校验报错：“仅执行（exec）模式才支持指定目标会话 ID”。
- 支持直接填写纯 chat ID，或带 `chat:` / `orca_session_id:` 前缀，校验时会自动去掉前缀并限制长度 ≤ 128、不含空白与控制字符。
- `exec` 规则命中且 `targetChatId` 非空时，直接以 `--chat <targetChatId>` 投递给 Bot：不新建会话、不重命名、不写 `sessions` / `sessionPools`；消息聚合、截图下载、去重、`replyPrompt` 等能力保持不变，提示词会注明“来自钉钉个人副驾驶规则 `<规则名>` 的实时事件推送”。

## 2. `exec` + `targetChatId` 直推即收（Fire-and-Forget）

- 仅在 `rule.mode === 'exec'` 且 `targetChatId` 非空、非本地模拟（`simulated`）时生效：
  - `orchestration send` 成功拿到回执 `requestId` 后不再轮询 `agent read` 等待 600 秒；
  - 任务直接标为 `executed`，`sessionChat = targetChatId`，`answer = '已直达投递至指定会话'`，立即持久化并释放 `activeBots` / `activeConversations` 锁。
- 本地模拟仍走既有逻辑（停在待审核，不发钉钉）；未配置 `targetChatId` 的原 `exec` / `review` / `auto` 行为保持不变。

## 3. 原子规则管理接口 + 可选 `expiresAt`

- 规则新增 `expiresAt?: string`（默认 `''`，非空时为合法 ISO-8601 时间戳）。启用规则到期后会在加载/启动、每 60 秒巡检以及收到事件匹配前自动置为 `enabled: false`，通过增量热更新停止不再使用的监听范围，不触发任务、不残留监听；`deactivate` 时清理巡检定时器。
- 复用 `bridge.save` 的按范围增量热更新逻辑抽成内部 `applyConfigHot`：新增范围启动新监听、移除范围停止旧监听，其他监听与任务不重启。
- 新增 3 个 `orca.panels.handle`：
  - `bridge.listRules`：返回 `{ running, profile, rules: [...] }`，每条含 `id/name/enabled/kind/targets/bot/targetChatId/mode/sessionMode/matchMode/prefix/allowedSenders/expiresAt/listenerStatus`。
  - `bridge.upsertRule`：入参 `{ rule, labels?, autoStart? }`，按 `rule.id` 原子新增或局部更新（与现有规则浅合并、`labels` 浅合并），校验后持久化并热生效；当前未监听且 `autoStart !== false` 且规则启用时自动启动监听；返回 `{ ok, action, rule, running, listeners, notice }`。
  - `bridge.removeRule`：入参 `{ id }`，原子删除并增量回收监听范围（无启用规则时停止监听）；返回 `{ ok, removed, remainingCount, running, listeners }`。
- 面板 `panel/model.mjs` 与 `panel/panel.js` 会完整保留并透传 `targetChatId`、`expiresAt`；规则编辑器“高级：会话与回复要求”中可查看及编辑这两个可选字段（目标会话 ID 仅在 `exec` 模式下可编辑）。

## 本地开发启用方式

> 注意：`orca plugin dev load` 会用同 key 的开发插件覆盖已安装插件（`local.dingtalk-personal-copilot`）。若当前有正在运行的已安装插件监听，请先确认可以中断后再执行；不要在有生产监听任务时随意加载/卸载。

```bash
# 首次加载（按提示完成审批指纹；若返回 approval_required，按其提示复制 fingerprint）
orca plugin dev load . --approve <fingerprint>

# 仅检查是否已加载（不会修改运行中插件）
orca plugin validate . --json
```

## 原子调用示例（`orca plugin dev request`）

以下命令需先用 `orca plugin dev load` 将该目录加载并审批为开发插件。

```bash
# 查看规则列表
orca plugin dev request local.dingtalk-personal-copilot bridge.listRules

# 新增规则（exec 模式直达指定会话；支持 chat: / orca_session_id: 前缀，服务端会规范化）
orca plugin dev request local.dingtalk-personal-copilot bridge.upsertRule --data '{
  "rule": {
    "id": "rule_ops_push",
    "name": "告警直达会话",
    "enabled": true,
    "kind": "group",
    "targets": ["cid_group_id"],
    "bot": "你的Bot",
    "prefix": "#ai ",
    "allowedSenders": "",
    "mode": "exec",
    "sessionMode": "single",
    "matchMode": "prefix",
    "replyPrompt": "",
    "targetChatId": "chat:你的OrcaChatID",
    "expiresAt": "2026-12-31T23:59:59+08:00"
  },
  "labels": { "cid_group_id": "示例群" },
  "autoStart": true
}'

# 局部更新已有规则（只需传要改的字段；可单独更新到期时间）
orca plugin dev request local.dingtalk-personal-copilot bridge.upsertRule --data '{
  "rule": { "id": "rule_ops_push", "expiresAt": "2026-12-31T23:59:59+08:00" }
}'

# 删除规则（原子回收对应监听范围）
orca plugin dev request local.dingtalk-personal-copilot bridge.removeRule --data '{"id": "rule_ops_push"}'
```

## 4. 守护自愈：休眠唤醒重连 + 第 5 次失败后低频探活

- 每 30 秒做一次轻量墙钟 tick；相邻 tick 间隔超过 90 秒判定为系统休眠唤醒（`isSleepWakeGap` 纯函数可单测）。仅当 `running === true` 且存在活跃监听范围时，逐个 scope 先优雅停止旧 `dws` 子进程、等待退出后再启动新子进程，避免同 scope 双进程并存；不中断正在进行的 Bot 任务，不修改配置 / jobs / seen，并提示“检测到系统休眠唤醒，已自动重连监听”。唤醒检测定时器 `unref` 且在 `deactivate` 时清理。
- 监听进程退出仍按 `3s → 10s → 30s → 60s` 退避重连；第 5 次失败进入 `error` 状态并仅发送 1 次桌面告警。之后不再永久放弃，而是调度每 5 分钟（`300000ms`）一次的低频探活重试：继续失败保持 `error` 且不再重复告警；一旦重启收到 `ready`，清零失败计数并恢复快速退避与绿色状态栏。`stop` / `halt` / `deactivate` / `stopScope` / `clearReconnectState` 会清理全部重连与低频探活定时器。
