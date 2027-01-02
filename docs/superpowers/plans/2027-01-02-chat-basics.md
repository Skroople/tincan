# Chat basics Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Reply, delete, search, @mention and "is typing" in two-person chats and in groups.

**Architecture:** Everything a person writes is already an encrypted body, so new fields go inside it and the server stays as it is. `ChatSource` gets the new actions, both sessions provide them, and the shared chat screen shows them. "Is typing" uses the existing live messages and is never stored.

**Tech Stack:** TypeScript, React, vitest. No new dependency.

**Spec:** this document. The user asked for the five functions and approved all decisions in advance.

## Global Constraints

- No server deploy, no new group protocol number. Versions before 0.6.0 stay connected. They show a reply as a normal message and a deleted message as an empty one.
- Notifications never show what was written.
- Values from other members are checked before use.

## Decisions

- **Reply:** the body has `reply`, the id of the message. The quote is read from that message, so an edit or a deletion shows there too. A click on it goes to the message and loads older ones on the way.
- **Delete:** only your own messages, after a question. The body becomes `{ text: '', deleted: true }` and the message disappears for everyone. In a group each computer also deletes the file. In a two-person chat the encrypted file stays on the server until it needs the space, because removing it needs a server update.
- **Search:** Ctrl+F or the magnifier. All words must occur. Capitals, accents and the Turkish dotless i make no difference. File names count. The search goes back through the whole history page by page; without a connection a two-person chat searches what is loaded.
- **Mention:** typing `@` offers names. The text holds `@Name`, and the reader's app recognises its own name. So nothing else is stored, and older versions can mention too. In a group the notification says who mentioned you.
- **Typing:** sent at most every 3 seconds while writing, shown until a message arrives or 6 seconds pass. In a group the host passes it on.

## Review Focus

1. Deleting a message whose picture is still loading: the picture must not come back.
2. A member names someone else's file in a deletion: only the file of the deleted message may go.
3. Names that start alike ("Ann", "Anna"), names with spaces, and an e-mail address such as `me@anna.com`.
4. A reply to a message that is deleted, or too old to be loaded.
5. The connection drops in the middle of a search.

### Task 1: Message content and text functions

**Files:** `src/renderer/src/lib/chat.ts`, new `src/renderer/src/lib/words.ts`, `test/chat.test.ts`, new `test/words.test.ts`

**Produces:** `MessageBody { text; file?; reply?: string; deleted?: boolean }`, `messageBody(value): MessageBody | null`, `unreadCount` without deleted ones; `plain(text)`, `matches(message, query)`, `nameParts(text, names): { text: string; name?: string }[]`, `suggestions(text, caret, names): { at: number; names: string[] } | null`, `class Typing(send, changed)` with `wrote()`, `sent()`, `sees(id)`, `stopped(id)`, `close()`.

### Task 2: Groups

**Files:** `lib/group/node.ts` (`{ t: 'typing'; id? }`, `NodeEvents.typing(id)`, `GroupNode.typing()`, `FileHooks.gone(item, file)`), `lib/group/link.ts`, `lib/group/files.ts`, `lib/group/session.ts`, their tests

### Task 3: Two-person chats

**Files:** `lib/connection.ts` (`history(before, take?)`), `lib/session.ts`

**Produces, in both sessions:** `state.typing: string[]`, `people: string[]`, `send(text, reply?)`, `erase(message)`, `typing()`, `older(): Promise<boolean>`, `everything(shown: (chat: Chat) => boolean): Promise<boolean>`. `everything` stops when `shown` returns false, and resolves to false when it could not reach the beginning.

### Task 4: The chat screen

**Files:** `ui/Messages.tsx`, `ui/Composer.tsx`, `ui/ChatPane.tsx`, new `ui/Search.tsx`, `style.css`

### Task 5: Checks with the real app

`scripts/groups.mjs basics`, the two-person script, screenshots in wide and narrow windows, and 0.5.0 next to the new version. README.
