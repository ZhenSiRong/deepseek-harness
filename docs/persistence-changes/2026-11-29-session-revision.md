---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-29-session-revision

English | [中文](2026-11-29-session-revision.zh.md)

## Summary

`revision/apply` is a new ordinary Session event. It names one current message-producing event and carries replacement content plus optional corrections spliced into that message's reasoning. A message projection makes the replacement the content every later request reads; the target keeps its role, identity, source, and surface position, and the log stays append-only.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

An older reader does not know the type and holds it required-on-read, so a log containing a revision is refused rather than misread; no silent reinterpretation is possible. A reader built after this change replays the event through its declared projection, so a log written before the change reads unchanged, and `deriveMessages()` yields the same messages as the writing process. The Session header version stays at 4.

<a id="verification"></a>
## Verification

`pnpm run gen-persistence-catalog` regenerated `known-event-types.ts` and the catalog pair; `pnpm run verify-persistence-changes --check` acknowledges the added root; `pnpm exec vitest run packages/session/session-revision/tests/revision.spec.ts` passes twelve cases, including a detached `foldSurface` replay of a revised log; `pnpm run build:artifacts` passes all eight gates.

<a id="dev-note"></a>
## Dev Note

None.
