# @aliendesk/chat-sdk: complete usage guide

This file is the full reference for `@aliendesk/chat-sdk`, written so that a developer or an AI coding agent can build a working chat screen from it alone. The same content is on the docs site: <https://docs.aliendesk.io/guides/chat-sdk-reference>. Type definitions ship in `dist/*.d.ts`.

## What it is

Alien Desk is an AI customer-support desk. Its AI agent answers from the brand's help center, can act inside the brand's own product for the signed-in user (through the product's MCP server, asking the user before any change), and hands the chat to the support team when needed. The team works these chats in the Alien Desk inbox.

This SDK is a thin client for the Alien Desk **Chat API**. It handles the session, sending, live events (Server-Sent Events), reconnecting and the user's tool token. **It draws nothing**: your app renders the messages.

Pick the right tool:

| You want | Use |
|---|---|
| A ready-made chat bubble or side panel | The Alien Desk widget (`loader.js`), not this SDK |
| Your own chat UI in a browser or app | **This SDK** with the brand's public key |
| To chat from your own server (a bot on another channel, a mobile backend) | The Chat API over HTTP with a secret key that has the `chat` scope: <https://docs.aliendesk.io/guides/chat-api-from-your-server>. This SDK does not take secret keys. |

## Install

```bash
npm install @aliendesk/chat-sdk
```

```js
import { createChat, ChatError } from '@aliendesk/chat-sdk';
```

ES modules only. Works in browsers with `fetch` and `ReadableStream`, and in Node 18+. Without a bundler, load `<script src="https://widget.aliendesk.io/sdk.js"></script>`: it defines `window.AlienDeskChat` with the same exports (`AlienDeskChat.createChat`).

## Before you write code

1. **Public key.** The brand's key starts with `pk_`. It is in Alien Desk under Brand settings → Chat widget (the `data-brand` value of the widget snippet). It is safe in a page.
2. **Allowed domains.** Every site the chat runs on must be listed in Brand settings → Chat widget → Allowed domains. A browser call from any other origin is refused with `403`. A brand with no allowed domains can't be used from a browser at all. Calls without an `Origin` header (Node, native apps) are not checked.
3. **Signed-in users need a `userHash`**, computed on **your server**, never in the browser: HMAC-SHA256 of the user id with the brand's identity secret (Brand settings → Chat widget → Identity verification), as lowercase hex.

   ```js
   // Node, on your server
   import { createHmac } from 'node:crypto';
   const userHash = createHmac('sha256', process.env.ALIENDESK_IDENTITY_SECRET).update(String(user.id)).digest('hex');
   ```

   Optional `emailHash` = HMAC-SHA256 of `` `${userId}:${email}` `` with the same secret: the email is then trusted too.
4. **Never put a secret API key (`adk_live_...`) in a page or an app.**

## Quick start

```js
import { createChat } from '@aliendesk/chat-sdk';

const chat = createChat({ key: 'pk_live_...' });

// Signed-in user (userHash from your server). For an anonymous visitor: await chat.start();
const session = await chat.identify({ userId: user.id, userHash, name: user.name, email: user.email });

// Carry on with the latest open chat, if there is one.
const open = session.conversations.find((c) => c.status !== 'closed');
if (open) render((await chat.open(open.id)).messages);

const byId = new Map();
const upsert = (m) => { byId.set(m.id, m); render([...byId.values()]); };

chat.on('message', upsert);           // every new message, the user's own included
chat.on('message.updated', upsert);   // a confirmation answered, feedback given
chat.on('delta', ({ text }) => showDraft(text)); // the AI's answer while it is written
chat.on('message', (m) => { if (m.kind === 'ai') hideDraft(); });
chat.on('sync', ({ messages }) => { byId.clear(); messages.forEach(upsert); }); // after a reconnect
chat.on('confirmation', ({ message }) => showConfirmCard(message.confirmation, (yes) => chat.confirm(yes)));
chat.on('error', (e) => console.warn('chat', e.code, e.message));

const { message } = await chat.send('Pause my Diwali campaign');
upsert(message);
```

### React

```jsx
import { useEffect, useMemo, useState } from 'react';
import { createChat } from '@aliendesk/chat-sdk';

export function useAlienDeskChat({ publicKey, user }) {
  const chat = useMemo(() => createChat({ key: publicKey }), [publicKey]); // one instance per key
  const [messages, setMessages] = useState([]);
  const [draft, setDraft] = useState('');

  useEffect(() => {
    const upsert = (m) => setMessages((list) => {
      const i = list.findIndex((x) => x.id === m.id);
      return i === -1 ? [...list, m] : list.map((x, j) => (j === i ? m : x));
    });
    const offs = [
      chat.on('message', (m) => { upsert(m); if (m.kind === 'ai') setDraft(''); }),
      chat.on('message.updated', upsert),
      chat.on('delta', ({ text }) => setDraft(text)),
      chat.on('sync', ({ messages }) => setMessages(messages)),
    ];
    (async () => {
      const s = user ? await chat.identify(user) : await chat.start(); // user = { userId, userHash, name, email }
      const open = s.conversations.find((c) => c.status !== 'closed');
      if (open) setMessages((await chat.open(open.id)).messages);
    })();
    return () => { offs.forEach((off) => off()); chat.close(); };
  }, [chat, user?.userId]);

  return { chat, messages, draft, send: (text) => chat.send(text) };
}
```

Render `message.text` as text (`{message.text}` in JSX, `textContent` in the DOM). **Never as HTML**: it comes from users, the team and the AI.

## Lifecycle

1. `createChat({ key })`: one instance per page (or per app). Nothing is sent yet.
2. `identify(user)` for a signed-in user, or `start()` for an anonymous visitor. Both open or resume the session and start the live events. Any other call opens the session itself if needed.
3. `open(id)` to show an existing chat, or just `send(text)`: with no open chat it starts one.
4. Listen with `on(...)`.
5. `signOut()` when the user signs out of your product. When another user signs in on the same device, call `identify()` with them: they get their own session.
6. `close()` when the screen goes away (stops events; the session stays for next time).

The session token is kept in `localStorage` (key `aliendesk.chat.<publicKey>`) in browsers, in memory elsewhere, so a reload continues the same chats. `storage: null` keeps it in memory only.

## API

### `createChat(options)`

| Option | Type | Default | |
|---|---|---|---|
| `key` | `string` | required | The brand's public key (`pk_...`). |
| `apiUrl` | `string` | `https://app.aliendesk.io` | The Alien Desk app address. |
| `storage` | `{ get, set, remove } \| null` | `localStorage` in browsers, memory elsewhere | Where the session token is kept. `null`: memory only. |
| `stream` | `boolean` | `true` | Read live events. `false`: poll `open()` yourself. |
| `locale` | `string` | | The user's language for a new session (`en`, `hi-IN`). |
| `resultCards` | `boolean` | `false` | Your screen draws your product's tool results as cards. Sent every time a session is opened or resumed. See "Result cards" below. |
| `fetch` | `typeof fetch` | global `fetch` | Your own fetch (tests, old runtimes). |
| `retryDelaysMs` | `number[]` | `[1000, 2000, 5000, 10000, 30000]` | Waits before a reconnect or a send retry; the last one repeats. |

Returns a `Chat`.

### Session

| Method | Returns | |
|---|---|---|
| `start()` | `Promise<ChatSession>` | Open or resume the session and read events. |
| `identify(user)` | `Promise<ChatSession>` | Sign the user in. `user`: `{ userId, userHash, emailHash?, name?, email?, phone?, attrs?, toolToken?, toolTokenExpiresAt? }`. Throws `ChatError` `bad_request` without `userId` and `userHash`. A wrong hash: `403`. |
| `signOut()` | `Promise<void>` | End the session, forget its token, close the stream. |
| `close()` | `void` | Stop events and the token timer. `start()` resumes. |
| `session` (getter) | `ChatSession \| null` | The current session. |
| `connection` (getter) | `'connecting' \| 'open' \| 'reconnecting' \| 'closed'` | Live events state. |

`ChatSession`: `{ sessionToken, stream, contact: { name, email, verified }, conversations: ChatConversation[] (newest first), brand: { name, logoUrl }, assistant: { name, avatarUrl }, team: { status: 'online' | 'away' | 'offline', hours }, toolTokenStored? }`.

### Chats and messages

| Method | Returns | |
|---|---|---|
| `conversations()` | `Promise<ChatConversation[]>` | The user's 10 most recent chats and email tickets, newest first. |
| `conversationsPage({ limit?, cursor? }?)` | `Promise<{ data: ChatConversation[], nextCursor }>` | The same list a page at a time, for older ones: `limit` 1 to 50 (default 10), `cursor` is the `nextCursor` of the page before (`null` on the last page). |
| `open(conversationId)` | `Promise<{ conversation, messages }>` | Load a chat (messages oldest first, up to 200) and make it the one `send()` writes to. |
| `newConversation()` | `void` | The next `send()` starts a new chat. |
| `conversationId` (getter) | `string \| null` | The chat `send()` writes to. |
| `send(text, { conversationId?, clientMessageId?, human? }?)` | `Promise<{ conversation, message, newConversation }>` | Send the user's message (1 to 4,000 characters). `message` is the user's own message; the answer arrives as events. `newConversation: true` when it started a chat (none open, or the open one was closed). `human: true` always starts a new chat straight with your team: it is handed over at once and the AI never answers it (the open chat stays as it is). If `conversation.awaitingEmail` is `true`, ask the user for an email and call `setEmail`. |

The following act on the open chat, or on the chat id passed as the last argument:

| Method | Returns | |
|---|---|---|
| `confirm(yes, conversationId?, { args? }?)` | `Promise<void>` | Answer the AI's confirmation card. A second answer does nothing. With Yes, `args` are the values the user changed on the card (see "Editable cards" below). |
| `askForPerson()` | `Promise<{ conversation, team: { status } }>` | Hand the chat to the team. If `conversation.awaitingEmail` is `true`, ask the user for an email and call `setEmail`. |
| `setEmail(email)` | `Promise<ChatConversation>` | Where replies go if the user leaves. |
| `end()` | `Promise<ChatConversation>` | End the chat. |
| `rate('good' \| 'poor', comment?)` | `Promise<ChatConversation>` | Rate it (when `ratingRequested`, or after it ended). |
| `markRead()` | `Promise<void>` | The user sees the latest replies; the team sees them as read. |
| `feedback(messageId, helpful)` | `Promise<void>` | Thumbs up or down on an AI answer. |

### Your product (connected product)

| Method | |
|---|---|
| `identify({ ..., toolToken, toolTokenExpiresAt })` | Pass the user's short-lived token for your product's tools (minted by your server, ~15 minutes). Only accepted with a valid `userHash` in the same call. |
| `onTokenRequest(fn)` | `fn` returns `{ toolToken, toolTokenExpiresAt }` or the token string (sync or async), or `null` if the user is signed out. Called about a minute before expiry and when the AI finds the token expired. Errors are emitted as `error`, not thrown. |
| `setToolToken(token, expiresAt?)` | `Promise<boolean>`: pass a fresh token yourself. Needs a prior `identify()`. `false` when it was already expired. |
| `context(object \| null)` | `Promise<void>`: where the user is (`{ page: 'campaign', campaignId: 'c_42' }`). A hint only; never put secrets in it. |
| `clientTools(tools \| null)` | `Promise<void>`: page actions the AI may trigger: `[{ name, description, parameters? (JSON Schema) }]`. They arrive as `action` events. |

`expiresAt` / `toolTokenExpiresAt` accept an ISO date or Unix seconds or milliseconds.

### Events: `chat.on(name, fn)` returns a function that stops listening

| Event | Payload | |
|---|---|---|
| `session` | `ChatSession` | A session opened (first call, `identify`, or a new one after the old ended). |
| `message` | `ChatMessage` | A new message, **including the user's own** (also returned by `send`): key your list by `id`. |
| `message.updated` | `ChatMessage` | A message changed (confirmation answered, feedback): replace it by `id`. |
| `conversation` | `ChatConversation` | Status, stage or assignee changed. |
| `delta` | `{ conversationId, text }` | The AI's answer so far (the full text so far, not a fragment). Replaced by the final `message`. |
| `step` | `{ conversationId, title, status: 'running' \| 'done' \| 'failed', tool, data }` | Something the AI does in your product ("List campaigns"). `tool` is your product's name for the tool (null for a built-in step); `data` is its structured result, on `done`, when `resultCards` is on (else null). |
| `typing` | `{ conversationId, who: 'ai' \| 'agent', name, on }` | Someone is writing. |
| `confirmation` | `{ conversationId, message }` | The AI asks the user to confirm a change: show `message.confirmation`, then `confirm(true \| false)`. |
| `action` | `{ conversationId, name, args }` | One of your `clientTools` was triggered. Validate `args`. Fire and forget. |
| `sync` | `{ conversation, messages }` | After a reconnect: the open chat as it is now. Replace what you show. |
| `connection` | `'connecting' \| 'open' \| 'reconnecting' \| 'closed'` | |
| `event` | `ChatEvent` | Every raw stream event. |
| `error` | `ChatError` | A background failure (token request, stream). Calls you make throw instead. |

### Types

`ChatMessage`:

| Field | |
|---|---|
| `id`, `conversationId` | |
| `kind` | `customer` (the user), `ai`, `agent` (a person on the team), `event` (handed over, assigned, solved: see `event.type`). |
| `author` | `{ type: 'contact' \| 'membership' \| 'ai' \| 'system', name }` |
| `text` | The message. AI answers may use simple Markdown (lists, links, bold): render it with a safe Markdown renderer or as plain text. |
| `steps` | `{ title, status, tool, data }[]`: what the AI did in your product for this answer. `tool` is your product's name for the tool (null for a built-in step); `data` is its structured result when `resultCards` was on (else null). |
| `confirmation` | `{ status, title, fields: { label, value }[], tool, args } \| null`. `title` is null for an action without a card (the text asks). `tool` is the tool that will run; `args` its arguments as JSON (null when empty or over 8,000 characters). |
| `suggestions` | Up to 3 short replies the user might send next: show them as buttons that call `send`. |
| `offerHuman` | The AI suggests talking to a person: show a button that calls `askForPerson()`. In a Chat API chat the AI never hands over by itself (not even when the user is upset or it keeps failing): it sets `offerHuman` and the user decides. |
| `sources` | `{ title, url, articleId }[]`: help articles the answer came from. |
| `attachments` | `{ id, name, mime, size }[]` (downloading is not in the Chat API yet). |
| `feedback` | `{ helpful } \| null` |
| `event` | For `kind: 'event'`: `{ type, data }`. |
| `createdAt` | ISO date. |

**Result cards.** Set `resultCards: true` when your screen draws what your product's tools return (a campaign list, a stats table) as cards. A tool that returns `structuredContent` (an MCP tool with an output schema) then has that object on the `step` event and in `message.steps[].data`, up to 24,000 characters of JSON; a bigger one is left out. The AI is told the user sees the result as a card, so it gives the takeaway in a sentence or two and does not repeat the list. Draw the card from `tool` (which tool) and `data` (its shape is your product's own); ignore a step whose `data` is null. Without `resultCards` nothing changes: `tool` is still set, `data` is null, and the AI describes results in full. The data is the user's own: it is shown to them only, never to your team in Alien Desk.

**Editable cards.** A card you draw from `confirmation.tool` and `confirmation.args` can let the user change the values before saying yes (the name of a new campaign, the text of an email, a list of leads). Send only what they changed, by argument name: `chat.confirm(true, conversationId, { args: { name: 'Diwali outreach' } })`. The change runs with those values in place of the AI's (`null` removes an argument; a name the tool does not take is dropped; at most 8,000 characters of JSON), the AI is told what the user changed, and the message's `confirmation.args` and `fields` show what ran. Edits are sent from SDK 0.1.8 (`chat.confirm.length` is 3 from that version; older versions ignore `args`).

**Changes the user asked for.** A tool of your product can run without a card when the user's own latest message asks for exactly that change ("start the campaign"): list it in the tool's `_meta` as `"io.aliendesk/runs-when-asked": true`, or with the values that may run this way, `{ "status": ["ACTIVE", "PAUSED"] }` (each named argument must have one of its values). The AI says whether the user asked; anything else still shows a card.

Step and confirmation `status`: `done`, `failed`, `unknown`, `awaiting_confirmation`, `declined`, `expired`. **`unknown`** means the change was sent to the product and no answer came back: it may or may not have happened. Tell the user to check before trying again.

`ChatConversation`: `{ id, number, channel: 'chat' | 'email', subject, status: 'open' | 'pending' | 'solved' | 'closed', stage: 'ai' | 'queued' | 'assigned', assignee: { name } | null, preview, unread, awaitingEmail, ratingRequested, csat: { label, submittedAt } | null, lastMessageAt, createdAt }`. `stage`: `ai` = the AI agent answers, `queued` = waiting for a person, `assigned` = a person has it.

`channel: 'email'` is an email ticket of the same person. The lists include them once the user's email is proven (`identify()` with `email` and `emailHash`): sign only an address you have verified yourself, because whoever holds it sees the tickets sent from it. `open()` and `send()` work on them like on a chat. The AI agent's answer to a message sent this way is shown in the chat only; your team's replies on an email ticket also go out by email. Label them in your list with `channel`.

Events arrive for every chat of the user, not only the open one, and on every tab and device where they are signed in: use `conversationId` to decide what to show, and `conversation.unread` for a marker in your list.

### Errors

Failed calls throw `ChatError` with `status` (HTTP status; `0` = no connection, or refused before sending), `code`, `message` and sometimes `fields` (validation errors per field).

| Status | Code | What to do |
|---|---|---|
| `400` | `bad_request` | Fix the input; see `fields`. |
| `401` | `unauthorized` | The SDK reopens the session and retries once by itself. |
| `403` | `forbidden` | Usually the page's origin is not in the brand's Allowed domains, or `userHash` is wrong. Read `message`. |
| `404` | `not_found` | Unknown chat or message id. |
| `409` | `in_progress` | The same message is still being sent. `send()` already retries this. |
| `429` | `rate_limited` | Too many calls: wait and retry. |
| `0` | various | Network down. `send()` retries with the same `clientMessageId`, so the message is never sent twice. |

## Rules that are easy to get wrong

- Create **one** `Chat` per key and reuse it. Several instances each open their own event stream.
- `send()` returns the user's message **and** the `message` event delivers it too: upsert by `id`, never append blindly.
- `delta` carries the whole answer so far. Replace the draft, don't append. Drop the draft when the AI's `message` arrives.
- After `sync`, replace the visible messages: events may have been missed while offline.
- Call `identify()` with `userHash` on every page load of a signed-in user (not only at sign-in), and `signOut()` when they sign out. Otherwise the next user on the device could see their chats.
- When `onTokenRequest` is set, `identify()` must have been called on that page: the fresh token is sent with the last `userId` and `userHash`.
- Show the confirmation card only for `confirmation.status === 'awaiting_confirmation'`, and disable it after the first click.
- Chats are named by the AI: a new chat's `subject` starts as the user's first message and is replaced, after the AI's first answer, by a short name in the user's language. It arrives as a `conversation` event.
- `context()` and `clientTools()` come from the browser: your server must still check every action against the user's own token.
- Never log the session token, the tool token or the identity secret.
- A chat with the AI is private to the user: agents on your team don't see it until it is handed over (`askForPerson()`, or `send(text, { human: true })` for a new chat). Owners and admins can read it in Aliendesk, never change it. Say so where you ask the user whether to share a chat.

## Limits

| | |
|---|---|
| Message length | 4,000 characters |
| Calls per session | 120 a minute |
| Messages per session | 20 a minute |
| Live event streams per session | 5 (a sixth closes the oldest) |
| `context` | 2,000 characters of JSON |
| `clientTools` | 10 tools; `name` lower_snake_case up to 40 characters; `description` up to 300 |

## Links

- Guide: <https://docs.aliendesk.io/guides/build-your-own-chat>
- Connect your product (tool tokens, MCP): <https://docs.aliendesk.io/guides/connect-your-product>
- Chat API reference: <https://docs.aliendesk.io/api-reference/chat/openChatSession>
- Source: <https://github.com/A2Dweb/aliendesk-chat-sdk>
