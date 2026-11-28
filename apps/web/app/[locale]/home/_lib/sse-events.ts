export class ConnectionLost extends Error {}

export function asConnectionLost(failure: unknown): never {
  throw failure instanceof TypeError ? new ConnectionLost() : failure;
}

export async function* sseEvents<E extends { event: string; data: unknown }>(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<E> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  for (;;) {
    const { value, done } = await reader.read().catch(asConnectionLost);
    if (done) {
      return;
    }
    buffered += decoder.decode(value, { stream: true });
    const frames = buffered.split('\n\n');
    buffered = frames.pop()!;
    for (const frame of frames) {
      const event = /^event: (.*)$/m.exec(frame)?.[1];
      if (event === undefined) {
        continue;
      }
      const [, data] = /^data: (.*)$/m.exec(frame)!;
      let stopping = true;
      try {
        yield { event, data: JSON.parse(data!) } as E;
        stopping = event === 'done' || event === 'error';
      } finally {
        if (stopping) {
          await reader.cancel();
        }
      }
      if (stopping) {
        return;
      }
    }
  }
}
