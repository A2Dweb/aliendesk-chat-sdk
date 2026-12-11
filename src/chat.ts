// createChat(): a product's own chat screen on Alien Desk. It opens the session,
// keeps its token, sends messages safely (a retry never sends twice), reads the live events and reconnects, and
// passes the user's tool token on when the AI needs a fresh one. No UI: the product draws its own.
import { ChatError } from './errors.js';
import { readEvents } from './sse.js';
import { expiryMs, refreshDelay, TOKEN_ASK_MIN_MS } from './tool-token.js';
import type { ChatConversation, ChatEvent, ChatMessage, ChatSession, ChatStream, ChatStreamEvent } from './types.js';

declare const __ALIENDESK_API_URL__: string | undefined;

/** The Alien Desk app the Chat API lives on. `sdk.js` is built with the address of the app that serves it. */
export const DEFAULT_API_URL = typeof __ALIENDESK_API_URL__ === 'string' ? __ALIENDESK_API_URL__ : 'https://app.aliendesk.io';

/** Where the session token is kept between page loads. */
export interface ChatStorage {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

export interface ChatOptions {
  /** The brand's public key (`pk_...`), the same one the widget uses. */
  key: string;
  apiUrl?: string;
  /** Default: localStorage in a browser, memory elsewhere. `null`: memory only (a reload starts a new visitor). */
  storage?: ChatStorage | null;
  /** Read live events (default true). Off: poll `open()` yourself. */
  stream?: boolean;
  /** The user's language for a new session (`en`, `hi-IN`). */
  locale?: string;
  /**
   * Your screen draws the results of your product's tools as cards. Sent every time a session is opened or resumed.
   * Then `step` events (on `done`) and `message.steps` carry the tool's structured result as `data`, `confirmation.args`
   * carries a pending change's arguments, and the AI keeps its answer short instead of repeating what the card shows.
   */
  resultCards?: boolean;
  /** Your own fetch (Node without a global fetch, tests). */
  fetch?: typeof fetch;
  /** Waits before reconnecting the stream or retrying a send, in ms; the last one repeats. Default 1, 2, 5, 10, 30 s. */
  retryDelaysMs?: number[];
}

/** The signed-in user, as for the widget's identify(). `userHash` is HMAC-SHA256 of `userId` with the brand's identity secret, made on your server. */
export interface ChatIdentity {
  userId: string | number;
  userHash: string;
  /** HMAC-SHA256 of `<userId>:<email>`: the email is then trusted too. */
  emailHash?: string;
  name?: string;
  email?: string;
  phone?: string;
  attrs?: Record<string, unknown>;
  /** The user's short-lived token for your product's tools (connected product). */
  toolToken?: string;
  /** ISO date, or Unix seconds or milliseconds. */
  toolTokenExpiresAt?: string | number;
}

export interface ToolTokenAnswer {
  toolToken: string;
  toolTokenExpiresAt?: string | number;
}

/** Your function that gets the signed-in user a fresh tool token from your server. */
export type TokenHandler = () => Promise<ToolTokenAnswer | string | null | undefined> | ToolTokenAnswer | string | null | undefined;

/** A page action the AI may trigger (`on('action')`). */
export interface ClientTool {
  name: string;
  description: string;
  parameters?: Record<string, unknown> | null;
}

export type ConnectionState = 'connecting' | 'open' | 'reconnecting' | 'closed';

export interface ChatEventMap {
  /** A session is open: after the first call, `identify()`, or opening a new one when the old one ended. */
  session: ChatSession;
  /** A new message: the user's own too (key your list by `message.id`: `send()` returns the same message). */
  message: ChatMessage;
  /** A message changed (a confirmation card answered, feedback given): replace it by id. */
  'message.updated': ChatMessage;
  conversation: ChatConversation;
  typing: { conversationId: string; who: 'ai' | 'agent'; name: string | null; on: boolean };
  /** The AI's answer so far, while it is written. The `message` that follows replaces it. */
  delta: { conversationId: string; text: string };
  /** `tool`: your product's name for the tool (null for a built-in step). `data`: its structured result, on `done`, when `resultCards` is on. */
  step: { conversationId: string; title: string; status: 'running' | 'done' | 'failed'; tool: string | null; data: Record<string, unknown> | null };
  /** The AI asks the user to confirm a change: show the card, then `confirm(true | false)`. */
  confirmation: { conversationId: string; message: ChatMessage };
  /** The AI asks your page to do something: one of your `clientTools`. */
  action: { conversationId: string; name: string; args: Record<string, unknown> };
  /** After a reconnect: the open chat as it is now (events may have been missed). Replace what you show. */
  sync: { conversation: ChatConversation; messages: ChatMessage[] };
  connection: ConnectionState;
  /** Every stream event as the server sent it. */
  event: ChatEvent;
  error: ChatError;
}

type Listener<K extends keyof ChatEventMap> = (payload: ChatEventMap[K]) => void;

export interface SendResult {
  conversation: ChatConversation;
  message: ChatMessage;
  /** The message started a new chat (none was open, or the open one had been closed). */
  newConversation: boolean;
}

const DEFAULT_DELAYS = [1000, 2000, 5000, 10_000, 30_000];

function memoryStorage(): ChatStorage {
  const m = new Map<string, string>();
  return { get: (k) => m.get(k) ?? null, set: (k, v) => void m.set(k, v), remove: (k) => void m.delete(k) };
}

function browserStorage(): ChatStorage | null {
  try {
    const ls = typeof window !== 'undefined' ? window.localStorage : undefined;
    if (!ls) return null;
    return {
      get: (k) => {
        try {
          return ls.getItem(k);
        } catch {
          return null;
        }
      },
      set: (k, v) => {
        try {
          ls.setItem(k, v);
        } catch {
          /* private mode, full storage: the session lasts for this page only */
        }
      },
      remove: (k) => {
        try {
          ls.removeItem(k);
        } catch {
          /* ignore */
        }
      },
    };
  } catch {
    return null;
  }
}

const newId = () => (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });

const unref = (t: ReturnType<typeof setTimeout>) => (t as { unref?: () => void }).unref?.();

export function createChat(options: ChatOptions) {
  if (!options?.key) throw new ChatError(0, 'bad_request', 'createChat() needs the brand\'s public key: { key: "pk_..." }.');
  const apiUrl = (options.apiUrl ?? DEFAULT_API_URL).replace(/\/+$/, '');
  const doFetch: typeof fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const storage = options.storage === null ? memoryStorage() : (options.storage ?? browserStorage() ?? memoryStorage());
  const storageKey = `aliendesk.chat.${options.key}`;
  const delays = options.retryDelaysMs?.length ? options.retryDelaysMs : DEFAULT_DELAYS;
  const delayFor = (attempt: number) => delays[Math.min(attempt, delays.length - 1)];

  const listeners = new Map<keyof ChatEventMap, Set<Listener<any>>>();
  let session: ChatSession | null = null;
  let opening: Promise<ChatSession> | null = null;
  /** The proven user, in memory only: a refreshed tool token is accepted only with their signed id. */
  let user: { id: string; hash: string } | null = null;
  let pendingHost: { context?: Record<string, unknown> | null; clientTools?: ClientTool[] | null } = {};
  let current: string | null = null;
  const deltas = new Map<string, string>();
  let tokenHandler: TokenHandler | null = null;
  let tokenTimer: ReturnType<typeof setTimeout> | null = null;
  let tokenExpiresAt: string | number | undefined;
  let lastTokenAsk = 0;
  let streamGen = 0;
  let streamCtl: AbortController | null = null;
  let connection: ConnectionState = 'closed';

  function emit<K extends keyof ChatEventMap>(type: K, payload: ChatEventMap[K]) {
    for (const fn of [...(listeners.get(type) ?? [])]) {
      try {
        fn(payload);
      } catch (e) {
        // A listener's own bug never stops the chat.
        if (type !== 'error') emit('error', new ChatError(0, 'listener_failed', `An "${String(type)}" listener threw: ${String((e as Error)?.message ?? e)}`));
      }
    }
  }

  function setConnection(state: ConnectionState) {
    if (state === connection) return;
    connection = state;
    emit('connection', state);
  }

  // ---------------------------------------------------------------------------------------------
  // HTTP
  // ---------------------------------------------------------------------------------------------

  async function request<T>(method: string, path: string, body?: unknown, opts: { session?: boolean; retry401?: boolean } = {}): Promise<T> {
    const useSession = opts.session !== false;
    const s = useSession ? await ready() : null;
    const headers: Record<string, string> = { accept: 'application/json' };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (s) headers.authorization = `Bearer ${s.sessionToken}`;
    let res: Response;
    try {
      res = await doFetch(`${apiUrl}/api/v1/chat${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch (e) {
      throw new ChatError(0, 'network', 'No connection to the chat. Check the internet connection and try again.', undefined, e);
    }
    const data = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string; fields?: Record<string, string> } } | null;
    if (!res.ok) {
      // The session ended elsewhere (signed out, removed): open a new one and try once more.
      if (res.status === 401 && s && opts.retry401 !== false) {
        if (session === s) forget();
        return request<T>(method, path, body, { ...opts, retry401: false });
      }
      throw new ChatError(res.status, data?.error?.code ?? 'error', data?.error?.message ?? `The chat answered ${res.status}.`, data?.error?.fields);
    }
    return data as T;
  }

  /** Retries a call that may not have arrived (no connection) or is still running (409), with the same body. */
  async function retrying<T>(run: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await run();
      } catch (e) {
        const err = e as ChatError;
        const again = err instanceof ChatError && (err.status === 0 || (err.status === 409 && err.code === 'in_progress'));
        if (!again || attempt >= 2) throw e;
        await sleep(delayFor(attempt));
      }
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Session
  // ---------------------------------------------------------------------------------------------

  function forget() {
    session = null;
    storage.remove(storageKey);
  }

  async function openSession(extra: Record<string, unknown>): Promise<ChatSession> {
    const host = pendingHost;
    const body = {
      key: options.key,
      ...(storage.get(storageKey) ? { sessionToken: storage.get(storageKey) } : {}),
      ...(options.locale ? { locale: options.locale } : {}),
      ...(options.resultCards !== undefined ? { resultCards: options.resultCards } : {}),
      ...(user ? { user: { id: user.id, hash: user.hash } } : {}),
      ...host,
      ...extra,
    };
    const s = await request<ChatSession>('POST', '/sessions', body, { session: false });
    pendingHost = {};
    session = s;
    storage.set(storageKey, s.sessionToken);
    emit('session', s);
    if (options.stream !== false) startStream(s.stream);
    return s;
  }

  /** The open session, opening (or resuming) one first. */
  function ready(): Promise<ChatSession> {
    if (session) return Promise.resolve(session);
    opening ??= openSession({}).finally(() => (opening = null));
    return opening;
  }

  // ---------------------------------------------------------------------------------------------
  // Tool token
  // ---------------------------------------------------------------------------------------------

  function scheduleToken(expiresAt: string | number | undefined) {
    tokenExpiresAt = expiresAt;
    if (tokenTimer) clearTimeout(tokenTimer);
    tokenTimer = null;
    const wait = tokenHandler ? refreshDelay(expiresAt, Date.now()) : null;
    if (wait === null) return;
    tokenTimer = setTimeout(() => void askForToken(false), wait);
    unref(tokenTimer);
  }

  async function askForToken(onDemand: boolean) {
    if (!tokenHandler || !user) return;
    if (onDemand && Date.now() - lastTokenAsk < TOKEN_ASK_MIN_MS) return;
    lastTokenAsk = Date.now();
    let answer: ToolTokenAnswer | string | null | undefined;
    try {
      answer = await tokenHandler();
    } catch (e) {
      emit('error', new ChatError(0, 'token_request_failed', `onTokenRequest failed: ${String((e as Error)?.message ?? e)}`, undefined, e));
      return;
    }
    // The token alone (a string), as the widget's onTokenRequest also takes.
    const next = typeof answer === 'string' ? { toolToken: answer } : answer;
    if (!next?.toolToken) return;
    try {
      await setToolToken(next.toolToken, next.toolTokenExpiresAt);
    } catch (e) {
      emit('error', e instanceof ChatError ? e : new ChatError(0, 'error', String(e)));
    }
  }

  async function setToolToken(toolToken: string, toolTokenExpiresAt?: string | number): Promise<boolean> {
    if (!user) throw new ChatError(0, 'not_identified', 'Call identify() with userId and userHash before passing a tool token.');
    const r = await request<{ stored: boolean }>('POST', '/sessions/current/tool-token', { user, toolToken, ...(toolTokenExpiresAt !== undefined ? { toolTokenExpiresAt } : {}) });
    if (r.stored) scheduleToken(toolTokenExpiresAt);
    return r.stored;
  }

  // ---------------------------------------------------------------------------------------------
  // Live events
  // ---------------------------------------------------------------------------------------------

  function stopStream() {
    streamGen++;
    streamCtl?.abort();
    streamCtl = null;
  }

  function startStream(first: ChatStream | null) {
    stopStream();
    const gen = streamGen;
    const ctl = new AbortController();
    streamCtl = ctl;
    void runStream(gen, ctl, first);
  }

  const live = (gen: number, ctl: AbortController) => gen === streamGen && !ctl.signal.aborted;

  async function runStream(gen: number, ctl: AbortController, first: ChatStream | null) {
    let ticket: ChatStream | null = first;
    let attempt = 0;
    let reconnect = false;
    while (live(gen, ctl)) {
      let expired = false;
      try {
        // A ticket close to its end is replaced first (it lasts an hour).
        if (!ticket || (expiryMs(ticket.expiresAt) ?? 0) - Date.now() < 5000) ticket = await request<ChatStream>('POST', '/sessions/current/stream-ticket');
        if (!live(gen, ctl)) return;
        setConnection(reconnect ? 'reconnecting' : 'connecting');
        const res = await doFetch(ticket.url, { headers: { accept: 'text/event-stream', authorization: `Bearer ${ticket.ticket}` }, signal: ctl.signal });
        if (!res.ok || !res.body) {
          const data = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
          const err = new ChatError(res.status, data?.error?.code ?? 'error', data?.error?.message ?? `The event stream answered ${res.status}.`);
          // This site may not read the stream: trying again won't change that.
          if (res.status === 403) {
            emit('error', err);
            setConnection('closed');
            return;
          }
          // An expired ticket, or a signed-out session: a new ticket (and if need be a new session) next time.
          if (res.status === 401) ticket = null;
          throw err;
        }
        await readEvents(
          res.body,
          (type, data) => {
            if (!live(gen, ctl)) return;
            const e = data as ChatStreamEvent;
            if (type === 'ready') {
              attempt = 0;
              setConnection('open');
              if (reconnect) void resync();
              return;
            }
            if (type === 'expired') {
              expired = true;
              ticket = null;
              return;
            }
            handle(e as ChatEvent);
          },
          ctl.signal,
        );
      } catch (e) {
        if (!live(gen, ctl)) return;
        if (e instanceof ChatError && e.status !== 0 && e.status !== 401) emit('error', e);
      }
      if (!live(gen, ctl)) return;
      reconnect = true;
      setConnection('reconnecting');
      // A ticket that ran out is replaced at once; a dropped connection waits a little longer each time.
      if (!expired) await sleep(delayFor(attempt++), ctl.signal);
    }
  }

  /** After a reconnect, the open chat is read again: events sent while the stream was down are not replayed. */
  async function resync() {
    deltas.clear();
    const id = current;
    if (!id) return;
    try {
      const r = await request<{ conversation: ChatConversation; messages: ChatMessage[] }>('GET', `/conversations/${encodeURIComponent(id)}`);
      if (current === id) emit('sync', r);
    } catch (e) {
      if (e instanceof ChatError) emit('error', e);
    }
  }

  const awaiting = (m: ChatMessage) => m.confirmation?.status === 'awaiting_confirmation';

  function handle(e: ChatEvent) {
    emit('event', e);
    switch (e.type) {
      case 'message.created':
        if (e.message.kind === 'ai') deltas.delete(e.conversationId);
        emit('message', e.message);
        if (awaiting(e.message)) emit('confirmation', { conversationId: e.conversationId, message: e.message });
        break;
      case 'message.updated':
        emit('message.updated', e.message);
        break;
      case 'conversation.updated':
        emit('conversation', e.conversation);
        break;
      case 'typing':
        emit('typing', { conversationId: e.conversationId, who: e.who, name: e.name, on: e.on });
        break;
      case 'ai.delta': {
        const text = (e.reset ? '' : (deltas.get(e.conversationId) ?? '')) + e.text;
        deltas.set(e.conversationId, text);
        emit('delta', { conversationId: e.conversationId, text });
        break;
      }
      case 'ai.step':
        emit('step', { conversationId: e.conversationId, title: e.title, status: e.status, tool: e.tool ?? null, data: e.data ?? null });
        break;
      case 'ai.action':
        emit('action', { conversationId: e.conversationId, name: e.name, args: e.args ?? {} });
        break;
      case 'ai.token_request':
        void askForToken(true);
        break;
    }
  }

  // ---------------------------------------------------------------------------------------------
  // The chat
  // ---------------------------------------------------------------------------------------------

  const enc = encodeURIComponent;
  const conversationOf = (id: string | undefined) => {
    const c = id ?? current;
    if (!c) throw new ChatError(0, 'no_conversation', 'No chat is open: send a message first, or open() one.');
    return c;
  };

  return {
    /** Open (or resume) the session now, and read its events. Every other call opens the session itself when needed. */
    async start(): Promise<ChatSession> {
      const s = await ready();
      if (options.stream !== false && !streamCtl) startStream(null);
      return s;
    },

    /** Sign the user in (their signed id), with their tool token if your product is connected. Call again for another user. */
    async identify(input: ChatIdentity): Promise<ChatSession> {
      if (input?.userId === undefined || input.userId === null || input.userId === '' || !input.userHash) throw new ChatError(0, 'bad_request', 'identify() needs userId and userHash.');
      const id = String(input.userId);
      if (user && user.id !== id) current = null;
      user = { id, hash: input.userHash };
      if (opening) await opening.catch(() => undefined);
      const s = await openSession({
        user: { id, hash: input.userHash, ...(input.emailHash ? { emailHash: input.emailHash } : {}), ...(input.name ? { name: input.name } : {}), ...(input.email ? { email: input.email } : {}), ...(input.phone ? { phone: input.phone } : {}), ...(input.attrs ? { attrs: input.attrs } : {}) },
        ...(input.toolToken ? { toolToken: input.toolToken, ...(input.toolTokenExpiresAt !== undefined ? { toolTokenExpiresAt: input.toolTokenExpiresAt } : {}) } : {}),
      });
      if (s.toolTokenStored) scheduleToken(input.toolTokenExpiresAt);
      return s;
    },

    /** The user signed out of your product: the session ends, its token is forgotten, the stream closes. */
    async signOut(): Promise<void> {
      const s = session;
      stopStream();
      if (tokenTimer) clearTimeout(tokenTimer);
      tokenTimer = null;
      if (s) await request('DELETE', '/sessions/current', undefined, { retry401: false }).catch((e) => (e instanceof ChatError && e.status === 401 ? undefined : Promise.reject(e)));
      forget();
      user = null;
      current = null;
      deltas.clear();
      setConnection('closed');
    },

    /** A fresh tool token for the AI's actions in your product (the user's own). Usually `onTokenRequest` does this. */
    setToolToken,

    /** Called when the AI needs a fresh tool token, and before the current one expires. Return `{ toolToken, toolTokenExpiresAt }` or the token alone. */
    onTokenRequest(fn: TokenHandler | null) {
      tokenHandler = fn;
      scheduleToken(tokenExpiresAt);
    },

    /** Where the user is in your product (a hint for the AI, never trusted). `null` clears it. */
    async context(value: Record<string, unknown> | null): Promise<void> {
      if (!session) {
        pendingHost.context = value;
        return;
      }
      await request('PUT', '/sessions/current/context', { context: value });
    },

    /** Page actions the AI may trigger; they arrive at `on('action')`. */
    async clientTools(tools: ClientTool[] | null): Promise<void> {
      if (!session) {
        pendingHost.clientTools = tools;
        return;
      }
      await request('PUT', '/sessions/current/context', { clientTools: tools });
    },

    /** The user's 10 most recent chats and email tickets, newest first. Older ones: `conversationsPage()`. */
    async conversations(): Promise<ChatConversation[]> {
      return (await request<{ data: ChatConversation[] }>('GET', '/conversations')).data;
    },

    /**
     * One page of the user's chats and email tickets, newest first: `limit` 1 to 50 (default 10), `cursor` the
     * `nextCursor` of the page before. `nextCursor` is null on the last page.
     */
    async conversationsPage(opts: { limit?: number; cursor?: string | null } = {}): Promise<{ data: ChatConversation[]; nextCursor: string | null }> {
      const q = [opts.limit !== undefined ? `limit=${enc(String(opts.limit))}` : '', opts.cursor ? `cursor=${enc(opts.cursor)}` : ''].filter(Boolean).join('&');
      const r = await request<{ data: ChatConversation[]; nextCursor?: string | null }>('GET', `/conversations${q ? `?${q}` : ''}`);
      return { data: r.data, nextCursor: r.nextCursor ?? null };
    },

    /** Load a chat and make it the one `send()` writes to. */
    async open(conversationId: string): Promise<{ conversation: ChatConversation; messages: ChatMessage[] }> {
      const r = await request<{ conversation: ChatConversation; messages: ChatMessage[] }>('GET', `/conversations/${enc(conversationId)}`);
      current = r.conversation.id;
      deltas.delete(current);
      return r;
    },

    /** The next `send()` starts a new chat. */
    newConversation() {
      current = null;
    },

    /** The chat `send()` writes to, or null before the first message. */
    get conversationId() {
      return current;
    },

    get session() {
      return session;
    },

    get connection() {
      return connection;
    },

    /**
     * Send a message: to the open chat, or a new one. A lost answer is retried with the same id, so the message is
     * never sent twice. The answer arrives as events (`delta`, `step`, then `message`).
     * `human: true` always starts a new chat, straight with the team: it is handed over at once and the AI never
     * answers it (the open chat, if any, is left as it is). Check `conversation.awaitingEmail` on the result.
     */
    async send(text: string, opts: { conversationId?: string; clientMessageId?: string; human?: boolean } = {}): Promise<SendResult> {
      const id = opts.human ? null : (opts.conversationId ?? current);
      const clientMessageId = opts.clientMessageId ?? newId();
      if (id) {
        const r = await retrying(() => request<SendResult>('POST', `/conversations/${enc(id)}/messages`, { text, clientMessageId }));
        current = r.conversation.id;
        return r;
      }
      const r = await retrying(() => request<{ conversation: ChatConversation; messages: ChatMessage[] }>('POST', '/conversations', opts.human ? { text, clientMessageId, human: true } : { text, clientMessageId }));
      current = r.conversation.id;
      const message = r.messages.find((m) => m.kind === 'customer') ?? r.messages[r.messages.length - 1];
      return { conversation: r.conversation, message, newConversation: true };
    },

    /**
     * Yes or No for the change the AI asked about. A second answer does nothing. `opts.args`: with Yes, the values the
     * user changed on the card (by argument name, as in `confirmation.args`); the change runs with them. (`opts` has
     * no default on purpose: `confirm.length` is 3 from 0.1.8, so a page can tell that edits are sent.)
     */
    async confirm(yes: boolean, conversationId?: string, opts?: { args?: Record<string, unknown> }): Promise<void> {
      const args = yes && opts?.args && typeof opts.args === 'object' && Object.keys(opts.args).length ? opts.args : undefined;
      await request('POST', `/conversations/${enc(conversationOf(conversationId))}/confirmation`, args ? { confirm: true, args } : { confirm: !!yes });
    },

    /** Hand the chat to a person on the team. */
    async askForPerson(conversationId?: string): Promise<{ conversation: ChatConversation; team: { status: 'online' | 'away' | 'offline' } }> {
      return request('POST', `/conversations/${enc(conversationOf(conversationId))}/human`, {});
    },

    /** Where replies go when the user leaves; a handover waiting for an email (`awaitingEmail`) goes ahead. */
    async setEmail(email: string, conversationId?: string): Promise<ChatConversation> {
      return (await request<{ conversation: ChatConversation }>('POST', `/conversations/${enc(conversationOf(conversationId))}/email`, { email })).conversation;
    },

    async end(conversationId?: string): Promise<ChatConversation> {
      return (await request<{ conversation: ChatConversation }>('POST', `/conversations/${enc(conversationOf(conversationId))}/end`, {})).conversation;
    },

    async rate(label: 'good' | 'poor', comment?: string, conversationId?: string): Promise<ChatConversation> {
      return (await request<{ conversation: ChatConversation }>('POST', `/conversations/${enc(conversationOf(conversationId))}/rating`, { label, ...(comment ? { comment } : {}) })).conversation;
    },

    /** The user has the chat open on its latest replies (the team sees them as read). */
    async markRead(conversationId?: string): Promise<void> {
      await request('POST', `/conversations/${enc(conversationOf(conversationId))}/read`, {});
    },

    /** Helpful or not, on an answer from the AI. */
    async feedback(messageId: string, helpful: boolean): Promise<void> {
      await request('POST', `/messages/${enc(messageId)}/feedback`, { helpful: !!helpful });
    },

    /** Listen to an event; returns the function that stops listening. */
    on<K extends keyof ChatEventMap>(type: K, fn: Listener<K>): () => void {
      let set = listeners.get(type);
      if (!set) listeners.set(type, (set = new Set()));
      set.add(fn);
      return () => void set.delete(fn);
    },

    /** Stop reading events and the token timer. The session stays: `start()` reads events again. */
    close() {
      stopStream();
      if (tokenTimer) clearTimeout(tokenTimer);
      tokenTimer = null;
      setConnection('closed');
    },
  };
}

export type Chat = ReturnType<typeof createChat>;
