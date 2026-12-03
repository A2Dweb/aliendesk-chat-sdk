# @aliendesk/chat-sdk

Build your own chat screen on [Alien Desk](https://aliendesk.io): the AI agent that answers from your help center, acts in your product for the signed-in user (and asks before it changes anything), and hands the chat to your team when needed. The SDK draws nothing. It handles the session, sending, live events, reconnecting and the user's tool token; your app draws the messages.

Full guide: [Build your own chat](https://docs.aliendesk.io/guides/build-your-own-chat).

**Complete reference: [`USAGE.md`](USAGE.md)**, shipped in the package (`node_modules/@aliendesk/chat-sdk/USAGE.md`). It lists every option, method, event and type, with the rules that are easy to get wrong. AI coding agents: read it before writing code with this SDK.

## Install

```bash
npm install @aliendesk/chat-sdk
```

Or without a bundler:

```html
<script src="https://widget.aliendesk.io/sdk.js"></script>
<!-- defines window.AlienDeskChat -->
```

## Quick start

```js
import { createChat } from '@aliendesk/chat-sdk';

const chat = createChat({ key: 'pk_...' }); // your brand's public key

// A signed-in user. userHash is an HMAC-SHA256 of the user id with your brand's identity secret, computed on your server.
const session = await chat.identify({ userId: user.id, userHash, name: user.name, email: user.email });
// Or an anonymous visitor: await chat.start();

chat.on('message', (message) => upsert(message));        // key your list by message.id
chat.on('message.updated', (message) => upsert(message));
chat.on('delta', ({ text }) => showDraft(text));          // the answer while it is written
chat.on('confirmation', ({ message }) => askToConfirm(message.confirmation, (yes) => chat.confirm(yes)));

await chat.send('Pause my Diwali campaign');
```

Show message text as text (`textContent` or your framework's normal binding), never as HTML.

## Before you start

- Add every site your chat runs on to **Brand settings → Chat widget → Allowed domains** in Alien Desk. Browser calls from other sites are refused.
- Never put a secret API key (`adk_live_...`) in a page or an app.
- To let the AI agent act in your product, pass the user's short-lived tool token with `identify` and register `chat.onTokenRequest(fn)`. See [Connect your product](https://docs.aliendesk.io/guides/connect-your-product).

## Requirements

Browsers with `fetch` and `ReadableStream`, or Node 18+. ES modules only.

## Licence

MIT
