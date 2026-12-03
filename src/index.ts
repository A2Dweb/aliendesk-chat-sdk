// @aliendesk/chat-sdk: build your own chat on Alien Desk. `createChat({ key })`, then `send()` and `on('message')`.
// The same module is `sdk.js` on the widget's host, as `window.AlienDeskChat`.
export { createChat, DEFAULT_API_URL } from './chat.js';
export type { Chat, ChatEventMap, ChatIdentity, ChatOptions, ChatStorage, ClientTool, ConnectionState, SendResult, TokenHandler, ToolTokenAnswer } from './chat.js';
export { ChatError } from './errors.js';
export type * from './types.js';
