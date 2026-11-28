import { act } from 'react';

export function sse(event: string, data: unknown) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

async function applyAndFlush(change: () => void) {
  await act(async () => {
    change();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

export function streamed() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(started) {
      controller = started;
    },
  });
  const encoder = new TextEncoder();

  return {
    response: new Response(body, {
      headers: { 'content-type': 'text/event-stream' },
    }),
    send: (text: string) =>
      applyAndFlush(() => controller.enqueue(encoder.encode(text))),
    close: () => applyAndFlush(() => controller.close()),
    fail: (error: Error) => applyAndFlush(() => controller.error(error)),
  };
}
