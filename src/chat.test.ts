// createChat() against a fake Chat API (fetch) and a fake event stream: sessions, safe sends, live events,
// reconnects and the tool token. No network is reached.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createChat, type Chat, type ChatEventMap, type ChatStorage } from './chat.js';
import type { ChatConversation, ChatMessage, ChatSession } from './types.js';

const API = 'https://app.test';
const STREAM_URL = 'https://ws.test/chat/events';
const KEY = 'pk_0123456789abcdef';

interface Call {
  method: string;
  url: string;
  path: string;
  headers: Record<string, string>;
  body: any;
}

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const fail = (status: number, code: string, message = code) => json({ error: { code, message } }, status);

/** An event stream the test writes to. */
function sse() {
  const enc = new TextEncoder();
  let ctl!: ReadableStreamDefaultController<Uint8Array>;
  const s = {
    cancelled: false,
    body: new ReadableStream<Uint8Array>({
      start: (c) => void (ctl = c),
      cancel: () => void (s.cancelled = true),
    }),
    send(type: string, data: unknown = { type }) {
      if (!s.cancelled) ctl.enqueue(enc.encode(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`));
    },
    end: () => ctl.close(),
  };
  return s;
}

const session = (n: number, over: Partial<ChatSession> = {}): ChatSession => ({
  sessionToken: `session-token-${n}`.padEnd(30, 'x'),
  stream: { url: STREAM_URL, ticket: `ticket-${n}`, expiresAt: new Date(Date.now() + 3_600_000).toISOString() },
  contact: { name: null, email: null, verified: false },
  conversations: [],
  brand: { name: 'Acme', logoUrl: null },
  assistant: { name: 'Nova', avatarUrl: null },
  team: { status: 'online', hours: null },
  ...over,
});

const conversation = (id: string, over: Partial<ChatConversation> = {}): ChatConversation => ({
  id,
  number: 1042,
  channel: 'chat',
  subject: 'Hello',
  status: 'open',
  stage: 'ai',
  assignee: null,
  preview: 'Hello',
  unread: 0,
  awaitingEmail: false,
  ratingRequested: false,
  csat: null,
  lastMessageAt: null,
  createdAt: null,
  ...over,
});

let ids = 0;
const message = (conversationId: string, over: Partial<ChatMessage> = {}): ChatMessage => ({
  id: `m${++ids}`,
  conversationId,
  kind: 'customer',
  author: { type: 'contact', name: null },
  text: 'Hi',
  attachments: [],
  sources: [],
  steps: [],
  confirmation: null,
  suggestions: [],
  offerHuman: false,
  event: null,
  feedback: null,
  createdAt: null,
  ...over,
});

function memory(): ChatStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return { map, get: (k) => map.get(k) ?? null, set: (k, v) => void map.set(k, v), remove: (k) => void map.delete(k) };
}

/** A fake Chat API: `route` answers each call (a value is sent as JSON, an Error is a lost connection). */
function api(route: (call: Call) => unknown) {
  const calls: Call[] = [];
  const fetchFn = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    const call: Call = { method: init.method ?? 'GET', url, path: url.startsWith(API) ? url.slice(`${API}/api/v1/chat`.length) : url, headers: (init.headers ?? {}) as Record<string, string>, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined };
    calls.push(call);
    const out = await route(call);
    if (out instanceof Error) throw out;
    return out instanceof Response ? out : json(out);
  }) as typeof fetch;
  return { fetch: fetchFn, calls, of: (method: string, path: string) => calls.filter((c) => c.method === method && c.path === path) };
}

/** The next `type` event of `chat` (optionally the first one `match` accepts). */
function next<K extends keyof ChatEventMap>(chat: Chat, type: K, match: (p: ChatEventMap[K]) => boolean = () => true, ms = 2000): Promise<ChatEventMap[K]> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => (off(), reject(new Error(`no "${String(type)}" event within ${ms} ms`))), ms);
    const off = chat.on(type, (p) => {
      if (!match(p)) return;
      clearTimeout(timer);
      off();
      resolve(p);
    });
  });
}

const chats: Chat[] = [];
const make = (opts: Partial<Parameters<typeof createChat>[0]> & { fetch: typeof fetch }) => {
  const c = createChat({ key: KEY, apiUrl: API, stream: false, storage: memory(), retryDelaysMs: [1], ...opts });
  chats.push(c);
  return c;
};
afterEach(() => {
  for (const c of chats.splice(0)) c.close();
});

// ---------------------------------------------------------------------------------------------

test('the first call opens the session with the brand key and keeps its token; the next page load resumes it', async () => {
  const store = memory();
  const a = api((c) => (c.path === '/sessions' ? session(1) : { data: [conversation('c1')] }));
  const chat = make({ fetch: a.fetch, storage: store });
  assert.equal((await chat.conversations())[0].id, 'c1');
  assert.deepEqual(a.calls[0].body, { key: KEY });
  assert.equal(a.calls[1].headers.authorization, `Bearer ${session(1).sessionToken}`);
  assert.equal(store.map.get(`aliendesk.chat.${KEY}`), session(1).sessionToken);

  const b = api(() => session(1));
  await make({ fetch: b.fetch, storage: store }).start();
  assert.equal(b.calls[0].body.sessionToken, session(1).sessionToken);
});

test('identify sends the signed user and their tool token; the id and hash are kept in memory only', async () => {
  const store = memory();
  const a = api(() => session(2, { contact: { name: 'Riya', email: null, verified: true }, toolTokenStored: true }));
  const chat = make({ fetch: a.fetch, storage: store });
  const s = await chat.identify({ userId: 42, userHash: 'signed-42', name: 'Riya', toolToken: 'tool-abc', toolTokenExpiresAt: new Date(Date.now() + 900_000).toISOString() });
  assert.equal(s.contact.verified, true);
  assert.deepEqual(a.calls[0].body.user, { id: '42', hash: 'signed-42', name: 'Riya' });
  assert.equal(a.calls[0].body.toolToken, 'tool-abc');
  assert.deepEqual([...store.map.values()], [session(2).sessionToken]);
  await assert.rejects(chat.identify({ userId: '', userHash: 'x' }), { code: 'bad_request' });
});

test('send starts a chat, then writes to it; each message has its own clientMessageId', async () => {
  const a = api((c) => {
    if (c.path === '/sessions') return session(1);
    if (c.path === '/conversations') return { conversation: conversation('c1'), messages: [message('c1', { text: c.body.text })] };
    return { conversation: conversation('c1'), message: message('c1', { text: c.body.text }), newConversation: false };
  });
  const chat = make({ fetch: a.fetch });
  const first = await chat.send('Pause my campaign');
  assert.equal(first.newConversation, true);
  assert.equal(chat.conversationId, 'c1');
  const second = await chat.send('The Diwali one');
  assert.equal(second.message.text, 'The Diwali one');
  const sent = a.calls.filter((c) => c.method === 'POST' && c.path !== '/sessions');
  assert.deepEqual(sent.map((c) => c.path), ['/conversations', '/conversations/c1/messages']);
  assert.ok(sent[0].body.clientMessageId && sent[0].body.clientMessageId !== sent[1].body.clientMessageId);
  chat.newConversation();
  assert.equal(chat.conversationId, null);
});

test('confirm sends Yes or No; with Yes, the values the user changed on the card go with it', async () => {
  const a = api((c) => (c.path === '/sessions' ? session(1) : { ok: true }));
  const chat = make({ fetch: a.fetch });
  await chat.confirm(true, 'c1');
  await chat.confirm(true, 'c1', { args: { name: 'Diwali outreach' } });
  await chat.confirm(false, 'c1', { args: { name: 'ignored' } });
  await chat.confirm(true, 'c1', { args: {} });
  assert.equal(chat.confirm.length, 3, 'a page tells that edits are sent from the length');
  assert.deepEqual(a.of('POST', '/conversations/c1/confirmation').map((c) => c.body), [
    { confirm: true },
    { confirm: true, args: { name: 'Diwali outreach' } },
    { confirm: false },
    { confirm: true },
  ]);
});

test('send with human: true always starts a new chat with the team, even with a chat open', async () => {
  let n = 0;
  const a = api((c) => {
    if (c.path === '/sessions') return session(1);
    if (c.path === '/conversations') return { conversation: conversation(`c${++n}`), messages: [message(`c${n}`, { text: c.body.text })] };
    return { conversation: conversation('c1'), message: message('c1', { text: c.body.text }), newConversation: false };
  });
  const chat = make({ fetch: a.fetch });
  await chat.send('Why did my warm-up stop?');
  const ticket = await chat.send('Please look at my warm-up', { human: true });
  assert.equal(ticket.newConversation, true);
  assert.equal(chat.conversationId, 'c2');
  const sent = a.calls.filter((c) => c.method === 'POST' && c.path !== '/sessions');
  assert.deepEqual(sent.map((c) => c.path), ['/conversations', '/conversations']);
  assert.equal(sent[0].body.human, undefined, 'a normal start says nothing about it');
  assert.equal(sent[1].body.human, true);
});

test('a send with no answer, or one still in flight (409), is tried again with the same clientMessageId', async () => {
  let tries = 0;
  const a = api((c) => {
    if (c.path === '/sessions') return session(1);
    tries++;
    if (tries === 1) return new TypeError('fetch failed');
    if (tries === 2) return fail(409, 'in_progress');
    return { conversation: conversation('c1'), messages: [message('c1')] };
  });
  const chat = make({ fetch: a.fetch });
  await chat.send('Hello');
  const sends = a.of('POST', '/conversations');
  assert.equal(sends.length, 3);
  assert.equal(new Set(sends.map((c) => c.body.clientMessageId)).size, 1);
  // Anything else is not retried.
  const b = api((c) => (c.path === '/sessions' ? session(1) : fail(400, 'bad_request', 'Write a message first.')));
  await assert.rejects(make({ fetch: b.fetch }).send(''), { status: 400, message: 'Write a message first.' });
  assert.equal(b.of('POST', '/conversations').length, 1);
});

test('a session that ended elsewhere (401) is replaced by a new one, and the call is made once more', async () => {
  const store = memory();
  let opened = 0;
  let refused = false;
  const a = api((c) => {
    if (c.path === '/sessions') return session(++opened);
    if (!refused) {
      refused = true;
      return fail(401, 'unauthorized');
    }
    return { data: [] };
  });
  const chat = make({ fetch: a.fetch, storage: store });
  assert.deepEqual(await chat.conversations(), []);
  const opens = a.of('POST', '/sessions');
  assert.equal(opens.length, 2);
  // The dead token is not offered again.
  assert.equal(opens[1].body.sessionToken, undefined);
  assert.equal(a.calls.at(-1)!.headers.authorization, `Bearer ${session(2).sessionToken}`);
  assert.equal(store.map.get(`aliendesk.chat.${KEY}`), session(2).sessionToken);
});

test('context and page actions set before the session go with it; afterwards they are saved on their own', async () => {
  const a = api((c) => (c.path === '/sessions' ? session(1) : { ok: true }));
  const chat = make({ fetch: a.fetch });
  await chat.context({ page: 'campaigns' });
  await chat.clientTools([{ name: 'open_campaign', description: 'Open a campaign' }]);
  assert.equal(a.calls.length, 0);
  await chat.start();
  assert.deepEqual(a.calls[0].body.context, { page: 'campaigns' });
  assert.equal(a.calls[0].body.clientTools[0].name, 'open_campaign');
  await chat.context({ page: 'billing' });
  assert.deepEqual(a.of('PUT', '/sessions/current/context')[0].body, { context: { page: 'billing' } });
});

test('resultCards is sent every time a session is opened, also after the old one ended', async () => {
  let opened = 0;
  let refused = false;
  const a = api((c) => {
    if (c.path === '/sessions') return session(++opened);
    if (!refused) {
      refused = true;
      return fail(401, 'unauthorized');
    }
    return { data: [] };
  });
  await make({ fetch: a.fetch, resultCards: true }).conversations();
  const opens = a.of('POST', '/sessions');
  assert.equal(opens.length, 2);
  assert.deepEqual(opens.map((c) => c.body.resultCards), [true, true]);
  // Not set: the field is not sent.
  const b = api((c) => (c.path === '/sessions' ? session(1) : { data: [] }));
  await make({ fetch: b.fetch }).conversations();
  assert.equal('resultCards' in b.of('POST', '/sessions')[0].body, false);
});

test('live events: the answer as it is written, steps, page actions, the confirmation card, typing', async () => {
  const stream = sse();
  const a = api((c) => (c.url === STREAM_URL ? new Response(stream.body, { headers: { 'content-type': 'text/event-stream' } }) : session(1)));
  const chat = make({ fetch: a.fetch, stream: true });
  const opened = next(chat, 'connection', (s) => s === 'open');
  await chat.start();
  assert.equal(a.calls.find((c) => c.url === STREAM_URL)!.headers.authorization, 'Bearer ticket-1');
  stream.send('ready', { type: 'ready', expiresAt: session(1).stream.expiresAt });
  await opened;

  const deltas: string[] = [];
  chat.on('delta', (d) => deltas.push(d.text));
  const step = next(chat, 'step');
  const doneStep = next(chat, 'step', (e) => e.status === 'done');
  const action = next(chat, 'action');
  const card = next(chat, 'confirmation');
  const typing = next(chat, 'typing');
  stream.send('typing', { type: 'typing', conversationId: 'c1', who: 'ai', name: 'Nova', on: true });
  stream.send('ai.delta', { type: 'ai.delta', conversationId: 'c1', text: 'Let me ', reset: true });
  stream.send('ai.delta', { type: 'ai.delta', conversationId: 'c1', text: 'check.', reset: false });
  // A server from before result cards sends neither field: they come out as null.
  stream.send('ai.step', { type: 'ai.step', conversationId: 'c1', title: 'List campaigns', status: 'running' });
  stream.send('ai.step', { type: 'ai.step', conversationId: 'c1', title: 'List campaigns', status: 'done', tool: 'list_campaigns', data: { campaigns: [{ id: 'c_1' }] } });
  stream.send('ai.delta', { type: 'ai.delta', conversationId: 'c1', text: 'Found it.', reset: true });
  stream.send('ai.action', { type: 'ai.action', conversationId: 'c1', name: 'open_campaign', args: { id: 'x' } });
  const asking = message('c1', { kind: 'ai', text: 'Pause it?', confirmation: { status: 'awaiting_confirmation', title: 'Pause campaign', fields: [{ label: 'Campaign', value: 'Diwali' }], tool: 'pause_campaign', args: { campaignId: 'c_1' } } });
  stream.send('message.created', { type: 'message.created', conversationId: 'c1', message: asking });

  assert.deepEqual(await typing, { conversationId: 'c1', who: 'ai', name: 'Nova', on: true });
  assert.deepEqual(await step, { conversationId: 'c1', title: 'List campaigns', status: 'running', tool: null, data: null });
  assert.deepEqual(await doneStep, { conversationId: 'c1', title: 'List campaigns', status: 'done', tool: 'list_campaigns', data: { campaigns: [{ id: 'c_1' }] } });
  assert.deepEqual(await action, { conversationId: 'c1', name: 'open_campaign', args: { id: 'x' } });
  assert.equal((await card).message.id, asking.id);
  assert.deepEqual(deltas, ['Let me ', 'Let me check.', 'Found it.']);
});

test('a dropped stream reconnects and reloads the open chat; a ticket that ran out is replaced', async () => {
  const streams: ReturnType<typeof sse>[] = [];
  const a = api((c) => {
    if (c.url === STREAM_URL) {
      const s = sse();
      streams.push(s);
      return new Response(s.body);
    }
    if (c.path === '/sessions') return session(1);
    if (c.path === '/sessions/current/stream-ticket') return { url: STREAM_URL, ticket: 'ticket-new', expiresAt: new Date(Date.now() + 3_600_000).toISOString() };
    return { conversation: conversation('c1'), messages: [message('c1')] };
  });
  const chat = make({ fetch: a.fetch, stream: true });
  await chat.open('c1');
  await new Promise((r) => setTimeout(r, 5));
  streams[0].send('ready', { type: 'ready', expiresAt: '' });
  await next(chat, 'connection', (s) => s === 'open');

  // The connection drops: the same ticket again, then the chat is read again.
  const synced = next(chat, 'sync');
  streams[0].end();
  await next(chat, 'connection', (s) => s === 'reconnecting');
  await new Promise((r) => setTimeout(r, 20));
  streams[1].send('ready', { type: 'ready', expiresAt: '' });
  assert.equal((await synced).conversation.id, 'c1');
  assert.equal(a.calls.filter((c) => c.url === STREAM_URL)[1].headers.authorization, 'Bearer ticket-1');

  // The ticket runs out: a new one is asked for, and used.
  streams[1].send('expired', { type: 'expired' });
  streams[1].end();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(a.of('POST', '/sessions/current/stream-ticket').length, 1);
  assert.equal(a.calls.filter((c) => c.url === STREAM_URL)[2].headers.authorization, 'Bearer ticket-new');
});

test('a site that may not read the stream (403) gets an error once, and no retries', async () => {
  const a = api((c) => (c.url === STREAM_URL ? fail(403, 'forbidden', 'evil.test is not one of this brand\'s allowed domains') : session(1)));
  const chat = make({ fetch: a.fetch, stream: true });
  const error = next(chat, 'error');
  await chat.start();
  assert.match((await error).message, /allowed domains/);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(a.calls.filter((c) => c.url === STREAM_URL).length, 1);
  assert.equal(chat.connection, 'closed');
});

test('when the AI needs a fresh tool token the page is asked (at most every 5 s), and it is sent with the signed user', async () => {
  const stream = sse();
  const a = api((c) => {
    if (c.url === STREAM_URL) return new Response(stream.body);
    if (c.path === '/sessions') return session(1, { toolTokenStored: false });
    return { stored: true };
  });
  const chat = make({ fetch: a.fetch, stream: true });
  let asked = 0;
  chat.onTokenRequest(async () => ({ toolToken: `fresh-${++asked}`, toolTokenExpiresAt: new Date(Date.now() + 900_000).toISOString() }));
  await chat.identify({ userId: 'u1', userHash: 'signed-u1' });
  stream.send('ready', { type: 'ready', expiresAt: '' });
  stream.send('ai.token_request', { type: 'ai.token_request', conversationId: 'c1' });
  stream.send('ai.token_request', { type: 'ai.token_request', conversationId: 'c1' });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(asked, 1);
  const sent = a.of('POST', '/sessions/current/tool-token');
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].body.user, { id: 'u1', hash: 'signed-u1' });
  assert.equal(sent[0].body.toolToken, 'fresh-1');
  // The token alone, as a string, works too (as in the widget).
  const plainStream = sse();
  const p = api((c) => (c.url === STREAM_URL ? new Response(plainStream.body) : c.path === '/sessions' ? session(2) : { stored: true }));
  const plain = make({ fetch: p.fetch, stream: true });
  plain.onTokenRequest(() => 'fresh-plain');
  await plain.identify({ userId: 'u2', userHash: 'signed-u2' });
  plainStream.send('ai.token_request', { type: 'ai.token_request', conversationId: 'c2' });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(p.of('POST', '/sessions/current/tool-token')[0]?.body.toolToken, 'fresh-plain');
  // Without a signed-in user there is nobody to hold a token.
  const b = api(() => session(1));
  await assert.rejects(make({ fetch: b.fetch }).setToolToken('t'), { code: 'not_identified' });
});

test('signOut ends the session, forgets its token and closes the stream; the next call starts a new visitor', async () => {
  const store = memory();
  const stream = sse();
  let opened = 0;
  const a = api((c) => {
    if (c.url === STREAM_URL) return new Response(stream.body);
    if (c.path === '/sessions') return session(++opened);
    return { ok: true, data: [] };
  });
  const chat = make({ fetch: a.fetch, storage: store, stream: true });
  await chat.identify({ userId: 'u1', userHash: 'signed-u1' });
  await new Promise((r) => setTimeout(r, 5));
  await chat.signOut();
  assert.equal(a.of('DELETE', '/sessions/current').length, 1);
  assert.equal(store.map.size, 0);
  assert.equal(stream.cancelled, true);
  assert.equal(chat.connection, 'closed');
  chat.close();
  const b = api(() => session(9));
  const again = make({ fetch: b.fetch, storage: store });
  await again.start();
  assert.deepEqual(b.calls[0].body, { key: KEY });
});

test('a listener that throws is reported as an error and the others still run', async () => {
  const stream = sse();
  const a = api((c) => (c.url === STREAM_URL ? new Response(stream.body) : session(1)));
  const chat = make({ fetch: a.fetch, stream: true });
  chat.on('message', () => {
    throw new Error('boom');
  });
  const got = next(chat, 'message');
  const error = next(chat, 'error');
  await chat.start();
  stream.send('ready', { type: 'ready', expiresAt: '' });
  stream.send('message.created', { type: 'message.created', conversationId: 'c1', message: message('c1') });
  await got;
  assert.match((await error).message, /boom/);
});
