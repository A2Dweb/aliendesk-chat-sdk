/** A Chat API call that failed. `status` 0: no answer (no connection) or refused before sending. */
export class ChatError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public fields?: Record<string, string>,
    public override cause?: unknown,
  ) {
    super(message);
    this.name = 'ChatError';
  }
}
