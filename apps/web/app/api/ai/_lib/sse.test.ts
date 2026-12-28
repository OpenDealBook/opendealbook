import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { eventStream, OutcomeNotSaved } from './sse';

const logged = vi.hoisted(() => [] as [object, string][]);

vi.mock('@odb/shared/logger', () => ({
  getLogger: () => ({
    error: (fields: object, message: string) => logged.push([fields, message]),
  }),
}));

const STREAM_FAILED =
  'event: error\ndata: {"error":"Something went wrong","code":"stream_failed"}\n\n';

const unhandled: unknown[] = [];
const record = (reason: unknown) => unhandled.push(reason);

const crashed = new Error('The run crashed');

async function crash(): Promise<void> {
  throw crashed;
}

async function notSaved(): Promise<void> {
  throw new OutcomeNotSaved('The check could not be saved');
}

function settled() {
  return new Promise((resolve) => setTimeout(resolve, 20));
}

beforeEach(() => {
  unhandled.length = 0;
  logged.length = 0;
  process.on('unhandledRejection', record);
});

afterEach(() => {
  process.off('unhandledRejection', record);
});

describe('eventStream', () => {
  it('marks the row failed before the client hears that the stream failed', async () => {
    const order: string[] = [];
    const response = eventStream(
      crash,
      async () => {
        await settled();
        order.push('marked');
      },
      {},
    );
    const reader = response.body!.getReader();

    const { value } = await reader.read();
    order.push('told');

    expect(new TextDecoder().decode(value)).toBe(STREAM_FAILED);
    expect(order).toEqual(['marked', 'told']);
    expect((await reader.read()).done).toBe(true);
  });

  it('still tells the client and closes when the row cannot be marked failed', async () => {
    const response = eventStream(crash, crash, {});

    expect(await response.text()).toBe(STREAM_FAILED);
    await settled();
    expect(unhandled).toEqual([]);
  });

  it('marks the row failed before the client hears that the outcome was not saved', async () => {
    const order: string[] = [];
    const response = eventStream(
      notSaved,
      async () => {
        await settled();
        order.push('marked');
      },
      {},
    );
    const reader = response.body!.getReader();

    const { value } = await reader.read();
    order.push('told');

    expect(new TextDecoder().decode(value)).toBe(
      'event: error\ndata: {"error":"The check could not be saved","code":"save_failed"}\n\n',
    );
    expect(order).toEqual(['marked', 'told']);
  });

  it('logs a crash with its error, but not an outcome the route logged as not saved', async () => {
    await eventStream(crash, async () => {}, { checkId: 'check-1' }).text();
    expect(logged).toEqual([
      [{ err: crashed, checkId: 'check-1' }, 'An AI event stream crashed'],
    ]);

    logged.length = 0;
    await eventStream(notSaved, async () => {}, {}).text();
    expect(logged).toEqual([]);
  });

  it('logs with its error a row that could not be marked failed', async () => {
    await eventStream(notSaved, crash, { checkId: 'check-1' }).text();

    expect(logged).toEqual([
      [
        { err: crashed, checkId: 'check-1' },
        'An AI run could not be marked failed',
      ],
    ]);
  });

  it('marks the row failed when the run crashes after the client left', async () => {
    let failRun!: (error: Error) => void;
    const marked: string[] = [];
    const response = eventStream(
      () =>
        new Promise<void>((_, reject) => {
          failRun = reject;
        }),
      async () => {
        marked.push('marked');
      },
      {},
    );
    await response.body!.cancel();

    failRun(new Error('The run crashed'));
    await settled();

    expect(marked).toEqual(['marked']);
    expect(unhandled).toEqual([]);
  });
});
