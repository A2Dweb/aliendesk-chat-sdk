// Server-Sent Events read from a fetch() body, so the ticket can go in a header (EventSource can't send one) and the
// same code runs in browsers and Node. Follows the format's rules: `event:` and `data:` fields, `:` comments,
// a blank line ends an event, CRLF or LF line ends.

/** Reads `body` until it ends or `signal` aborts. `data` is parsed as JSON; an event whose data isn't JSON is skipped. */
export async function readEvents(body: ReadableStream<Uint8Array>, onEvent: (type: string, data: unknown) => void, signal?: AbortSignal): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const stop = () => void reader.cancel().catch(() => undefined);
  signal?.addEventListener('abort', stop, { once: true });
  let buffer = '';
  let event = '';
  let data: string[] = [];

  const line = (text: string) => {
    if (text === '') {
      if (data.length) {
        let parsed: unknown;
        let ok = true;
        try {
          parsed = JSON.parse(data.join('\n'));
        } catch {
          ok = false;
        }
        if (ok) onEvent(event || 'message', parsed);
      }
      event = '';
      data = [];
      return;
    }
    if (text.startsWith(':')) return;
    const colon = text.indexOf(':');
    const field = colon < 0 ? text : text.slice(0, colon);
    let value = colon < 0 ? '' : text.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') event = value;
    else if (field === 'data') data.push(value);
  };

  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let end: number;
      while ((end = buffer.indexOf('\n')) >= 0) {
        line(buffer.slice(0, end).replace(/\r$/, ''));
        buffer = buffer.slice(end + 1);
      }
    }
  } finally {
    signal?.removeEventListener('abort', stop);
  }
}
