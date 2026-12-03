// USAGE.md is the reference AI coding agents read in node_modules: every method and every event must be in it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createChat, type ChatEventMap } from './chat.js';

const usage = readFileSync(new URL('../USAGE.md', import.meta.url), 'utf8');

test('USAGE.md documents every method of a chat', () => {
  const chat = createChat({ key: 'pk_test', storage: null, stream: false, fetch: async () => new Response('{}') });
  const missing = Object.keys(Object.getOwnPropertyDescriptors(chat)).filter((name) => !usage.includes(`\`${name}`));
  assert.deepEqual(missing, []);
});

test('USAGE.md documents every event', () => {
  // A new event fails the typecheck here until it is listed, and then this test until USAGE.md has it.
  const events: Record<keyof ChatEventMap, true> = { session: true, message: true, 'message.updated': true, conversation: true, typing: true, delta: true, step: true, confirmation: true, action: true, sync: true, connection: true, event: true, error: true };
  const missing = Object.keys(events).filter((name) => !usage.includes(`| \`${name}\``));
  assert.deepEqual(missing, []);
});
