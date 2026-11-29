---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-11-29-session-revision

[English](2026-11-29-session-revision.md) | 中文

## 概述

`revision/apply` 是一个新增的普通 Session 事件。它指向一条当前产生消息的事件，携带替换内容，以及可选的、拼接进该消息思考文本的更正。消息投影让替换后的内容成为之后每次请求读到的内容；目标保留其角色、身份、来源与 surface 位置，日志保持只追加。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-11-29-session-revision
baseline: false
changes:
  - root: "event:revision/apply"
    previous: null
    after: "c0b5933f97b07503c4c7083174135c265278e859e4db52d6306b6f9de9e5fb4e"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

旧读取器不认识该类型，会把它当作必读事件，因此遇到含修订的日志会整份拒绝，而不是误读；不存在静默的重新解释。本次变更之后的读取器会按其声明的投影重放该事件，所以变更之前写出的日志读起来与原来完全一致，`deriveMessages()` 与写入进程得到相同的消息。Session header 版本仍为 4。

<a id="verification"></a>
## 验证

`pnpm run gen-persistence-catalog` 重新生成了 `known-event-types.ts` 与目录对；`pnpm run verify-persistence-changes --check` 确认了新增根；`pnpm exec vitest run packages/session/session-revision/tests/revision.spec.ts` 十二条用例通过，其中包含对修订后日志的离线 `foldSurface` 重放；`pnpm run build:artifacts` 八个 gate 全过。

<a id="dev-note"></a>
## 开发备注

无。
