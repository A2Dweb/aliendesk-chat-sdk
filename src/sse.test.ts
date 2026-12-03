import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readEvents } from './sse.js';

/** A body that hands over `chunks` one read at a time, as a network would. */
const body = (...chunks: string[]) => {
  const enc = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(c) {
      for (const x of chunks) c.enqueue(enc.encode(x));
      c.close();
    },
  });
};

async function read(...chunks: string[]) {
  const out: [string, unknown][] = [];
  await readEvents(body(...chunks), (type, data) => out.push([type, data]));
  return out;
}

test('events split anywhere across chunks are put back together', async () => {
  assert.deepEqual(await read('retry: 3000\n\nevent: rea', 'dy\ndata: {"type":"re', 'ady"}\n', '\n'), [['ready', { type: 'ready' }]]);
});

test('CRLF line ends, comments, several data lines and the default event name', async () => {
  assert.deepEqual(await read(': ping\r\n\r\nevent: a\r\ndata: [1,\r\ndata: 2]\r\n\r\ndata: {"x":1}\n\n'), [
    ['a', [1, 2]],
    ['message', { x: 1 }],
  ]);
});

test('an event whose data is not JSON, or that has no data, is skipped; an unfinished one at the end is dropped', async () => {
  assert.deepEqual(await read('event: a\ndata: not json\n\nevent: b\n\nevent: c\ndata: {"ok":true}\n\nevent: d\ndata: {"half":'), [['c', { ok: true }]]);
});

test('aborting stops reading a stream that never ends', async () => {
  const ctl = new AbortController();
  const endless = new ReadableStream<Uint8Array>({ start() {} });
  const done = readEvents(endless, () => undefined, ctl.signal);
  ctl.abort();
  await done;
});
