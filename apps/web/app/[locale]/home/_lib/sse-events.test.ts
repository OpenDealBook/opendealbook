import { describe, expect, it } from 'vitest';

import { asConnectionLost, ConnectionLost, sseEvents } from './sse-events';

type TestEvent =
  | { event: 'progress'; data: { kind: string } }
  | { event: 'done'; data: { id: string } };

function body(...chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

async function collect(stream: ReadableStream<Uint8Array>) {
  const events: TestEvent[] = [];
  for await (const event of sseEvents<TestEvent>(stream)) {
    events.push(event);
  }
  return events;
}

describe('sseEvents', () => {
  it('yields each event with its parsed data, joining frames split across chunks', async () => {
    const events = await collect(
      body(
        'event: progress\ndata: {"kind":"wor',
        'king"}\n\nevent: done\n',
        'data: {"id":"q-7"}\n\n',
      ),
    );

    expect(events).toEqual([
      { event: 'progress', data: { kind: 'working' } },
      { event: 'done', data: { id: 'q-7' } },
    ]);
  });

  it('skips a frame without an event line', async () => {
    const events = await collect(
      body(': keep-alive\n\nevent: done\ndata: {"id":"q-7"}\n\n'),
    );

    expect(events).toEqual([{ event: 'done', data: { id: 'q-7' } }]);
  });

  it.each(['done', 'error'])(
    'stops reading after a %s event',
    async (terminal) => {
      const events = await collect(
        body(
          `event: ${terminal}\ndata: {"id":"q-7"}\n\n` +
            'event: progress\ndata: {"kind":"working"}\n\n',
        ),
      );

      expect(events).toEqual([{ event: terminal, data: { id: 'q-7' } }]);
    },
  );

  function left(open: string) {
    const stream = {
      cancelled: false,
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(open));
        },
        cancel() {
          stream.cancelled = true;
        },
      }),
    };
    return stream;
  }

  it('cancels a stream left open after a done event', async () => {
    const stream = left('event: done\ndata: {"id":"q-7"}\n\n');

    await collect(stream.body);

    expect(stream.cancelled).toBe(true);
  });

  it('cancels the stream when the caller stops early', async () => {
    const stream = left('event: progress\ndata: {"kind":"working"}\n\n');

    for await (const _ of sseEvents<TestEvent>(stream.body)) {
      break;
    }

    expect(stream.cancelled).toBe(true);
  });

  it('reports a dropped connection as ConnectionLost', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new TypeError('network error'));
      },
    });

    await expect(collect(stream)).rejects.toBeInstanceOf(ConnectionLost);
  });

  it('rethrows a failure that is not a dropped connection', () => {
    const failure = new SyntaxError('Unexpected token');

    expect(() => asConnectionLost(failure)).toThrow(failure);
  });
});
