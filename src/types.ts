// What the Chat API answers and streams. A copy of the server's own types (`@aliendesk/shared/chat-api`), so this
// package stands alone; `types.check.ts` fails the typecheck when the two drift apart.

export type ConversationStatus = 'open' | 'pending' | 'solved' | 'closed';
/** `ai`: the AI agent is answering. `queued`: waiting for a person. `assigned`: a person has it. */
export type Stage = 'ai' | 'queued' | 'assigned';
export type AuthorType = 'contact' | 'membership' | 'ai' | 'system';
/** `unknown`: a change was sent to the product and no answer came back; check before trying again. */
export type ToolCallStatus = 'done' | 'failed' | 'unknown' | 'awaiting_confirmation' | 'declined' | 'expired';

export interface ChatConversation {
  id: string;
  /** The ticket number the team sees. */
  number: number;
  /** `chat`: started in a chat. `email`: an email ticket of the same person; the team's replies on it also go out by email. */
  channel: 'chat' | 'email';
  subject: string;
  status: ConversationStatus;
  stage: Stage;
  /** The person handling it (first name), once one is. */
  assignee: { name: string } | null;
  /** Start of the latest message. */
  preview: string;
  /** Replies the user has not read yet. */
  unread: number;
  /** The handover to a person waits for the user's email: send it with `setEmail()`. */
  awaitingEmail: boolean;
  /** The user may rate the chat now. */
  ratingRequested: boolean;
  csat: { label: 'good' | 'poor' | null; submittedAt: string | null } | null;
  lastMessageAt: string | null;
  createdAt: string | null;
}

/** A step the AI took in the product for this answer ("List campaigns"): title, outcome, and for a product tool its name and result. */
export interface ChatStep {
  title: string;
  status: ToolCallStatus;
  /** The product tool's own name (`list_campaigns`), for a tool of your product. Null for the AI's built-in steps. */
  tool: string | null;
  /** The tool's structured result, kept only when the session set `resultCards` and the tool returned one (up to 24,000 characters of JSON). Null otherwise. */
  data: Record<string, unknown> | null;
}

/** A change in the product the user is asked to confirm with `confirm()`. */
export interface ChatConfirmation {
  status: ToolCallStatus;
  /** What will be done ("Pause campaign"). Null for an action without a card: the message text asks. */
  title: string | null;
  /** The user's own request, as label and value. */
  fields: { label: string; value: string }[];
  /** The product tool that will run (`pause_campaign`). Null when it is not known. */
  tool: string | null;
  /** The arguments it will run with, as JSON (up to 8,000 characters). Null when there are none to show or they are too large. */
  args: Record<string, unknown> | null;
}

export interface ChatMessage {
  id: string;
  conversationId: string;
  /** `customer`: the user. `ai`: the AI agent. `agent`: a person on the team. `event`: something happened (handed over, assigned, solved). */
  kind: 'customer' | 'ai' | 'agent' | 'event';
  author: { type: AuthorType; name: string | null };
  text: string;
  attachments: { id: string; name: string; mime: string; size: number }[];
  /** Help articles or pages the answer came from. */
  sources: { title: string; url: string | null; articleId: string | null }[];
  steps: ChatStep[];
  confirmation: ChatConfirmation | null;
  /** Short replies the user might send next. */
  suggestions: string[];
  /** The AI suggests talking to a person. */
  offerHuman: boolean;
  event: { type: string; data: { name: string | null; from: string | null; to: string | null; reason: string | null; by: string | null } | null } | null;
  feedback: { helpful: boolean } | null;
  createdAt: string | null;
}

/** Where to read the session's live events. The ticket lasts an hour; the SDK gets the next one itself. */
export interface ChatStream {
  url: string;
  ticket: string;
  expiresAt: string;
}

/** One event of the stream, as the server sends it. */
export type ChatEvent =
  | { type: 'message.created'; conversationId: string; message: ChatMessage }
  | { type: 'message.updated'; conversationId: string; message: ChatMessage }
  | { type: 'conversation.updated'; conversationId: string; conversation: ChatConversation }
  | { type: 'typing'; conversationId: string; who: 'ai' | 'agent'; name: string | null; on: boolean }
  | { type: 'ai.delta'; conversationId: string; text: string; reset: boolean }
  | { type: 'ai.step'; conversationId: string; title: string; status: 'running' | 'done' | 'failed'; tool: string | null; data: Record<string, unknown> | null }
  | { type: 'ai.action'; conversationId: string; name: string; args: Record<string, unknown> }
  | { type: 'ai.token_request'; conversationId: string };

export type ChatStreamEvent = { type: 'ready'; expiresAt: string } | { type: 'expired' } | ChatEvent;

export interface ChatSession {
  sessionToken: string;
  stream: ChatStream;
  contact: { name: string | null; email: string | null; verified: boolean };
  /** The user's most recent chats, newest first. */
  conversations: ChatConversation[];
  brand: { name: string; logoUrl: string | null };
  assistant: { name: string; avatarUrl: string | null };
  team: { status: 'online' | 'away' | 'offline'; hours: string | null };
  /** Set when a tool token was sent: whether it is now in use. */
  toolTokenStored?: boolean;
}
