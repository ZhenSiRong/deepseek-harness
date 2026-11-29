# @deepseek-ai/dsh-session-revision

Human-authored revisions of existing conversation messages.

A revision is a durable event (`revision/apply`) that replaces the text of one current message and, optionally, splices attributed corrections into its reasoning. The target keeps its role, identity, source, and surface position, so every later request reads the new text where the old text was and the session log stays append-only. `Session.deriveMessages()` applies the change through a message projection; the Web transcript reads the same projection, so the row and the request never disagree.

## Commands

| Command | Effect |
| --- | --- |
| `/rewrite-user <seq\|last> <text>` | Replace the text of one user message. |
| `/rewrite-agent <seq\|last> <text>` | Replace the text of one assistant message. |
| `/think <seq\|last> <offset> <text>` | Splice `[人工更正 · 你] <text>` into the reasoning at `offset`. |
| `/unrewrite <seq\|last>` | Restore the content the latest revision replaced, one revision at a time. |
| `/hide <startSeq> <endSeq\|last>` | Drop one contiguous surface range behind a single placeholder message. |

Text revision is silent to the model. Reasoning injection is attributed: every inserted sentence carries a marker naming the human author, because editing what the model thought must not read as something it thought by itself.

## Model Experience

### Revised message text

#### What the model sees

The target message carries the replacement content at its original position: same role, same identity, same neighbours. Non-text blocks (tool calls, images) are preserved. A reasoning correction appears inside that message's first reasoning block, prefixed with the attribution marker.

#### Token effect

The revision replaces the original text tokens of one message; every other message and tool block keeps its count. A reasoning correction adds its own text plus the marker. A `/hide` range collapses to one placeholder message, so it removes tokens for the whole range.

#### KV Cache effect

A text revision changes the request at the revised message, so provider cache reuse ends there and resumes after it. `/hide` shortens the request at the cut, so every later token misses the cache, exactly as a compaction checkpoint does.

## Known Limitations and Deferred Work

- No author or reason field on the event: the marker text is the only attribution, and nothing records why a revision happened. The transcript cannot yet show who changed a message.
- `/hide` has no placeholder-free form. A surface replacement needs a body, so a dropped range always leaves one visible line for the model.
- Reasoning corrections land in the first reasoning block only, and only at an offset recorded at write time; a later revision can shift where that offset points.
- The transcript hides nothing: shadowed messages stay visible above the compaction or placeholder marker, matching the Session's append-origin transcript rule.
- Locale dictionaries carry the reasoning-editor copy in Chinese and English; the other six locales reuse the English strings until they are translated.
- Command handlers have no unit tests; the projection, the role-scoped rewrites, the offset splice, and the refusals are covered in `tests/revision.spec.ts`.
- No persistence change record or recorded-session snapshot accompanies the new event type yet.
