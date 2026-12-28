import { getLogger } from '@odb/shared/logger';

function sseFrame(event: string, data: unknown): Uint8Array {
  return new TextEncoder().encode(
    `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
  );
}

export class OutcomeNotSaved extends Error {}

export function eventStream(
  run: (send: (event: string, data: unknown) => void) => Promise<void>,
  markFailed: () => Promise<void>,
  context: Record<string, string>,
): Response {
  let open = true;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (event: string, data: unknown) => {
        if (open) {
          controller.enqueue(sseFrame(event, data));
        }
      };
      void run(send)
        .catch(async (error: unknown) => {
          if (!(error instanceof OutcomeNotSaved)) {
            getLogger().error(
              { err: error, ...context },
              'An AI event stream crashed',
            );
          }
          await markFailed().catch((markError: unknown) => {
            getLogger().error(
              { err: markError, ...context },
              'An AI run could not be marked failed',
            );
          });
          send(
            'error',
            error instanceof OutcomeNotSaved
              ? { error: error.message, code: 'save_failed' }
              : { error: 'Something went wrong', code: 'stream_failed' },
          );
        })
        .finally(() => {
          if (open) {
            controller.close();
          }
        });
    },
    cancel() {
      open = false;
    },
  });

  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
    },
  });
}
