// @vitest-environment jsdom
import { act } from 'react';

import { NextIntlClientProvider } from 'next-intl';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  SellerAnswerCheck,
  TeamQuestion,
} from '@odb/seller-rooms/questions/queries.ts';

import messages from '../../../../messages/en.json';
import { SellerRoomQuestions } from './seller-room-questions';

const server = vi.hoisted(() => ({
  forward: vi.fn(),
  ask: vi.fn(),
  refresh: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock('@odb/supabase/client', () => ({
  getSupabaseBrowserClient: () => ({ rpc: server.rpc }),
}));

vi.mock('@odb/seller-rooms/questions/actions.ts', () => ({
  forwardSellerAnswer: server.forward,
  askSeller: server.ask,
  askSellerAboutLenderAsk: vi.fn(),
}));
vi.mock('next/navigation', () => ({
  useParams: () => ({ account: 'acme', id: 'deal-1' }),
  useRouter: () => ({ refresh: server.refresh }),
}));

const CHURN_SHEET = {
  documentId: 'doc-1',
  documentName: 'customers.xlsx',
  version: 1,
  fromOcr: false,
  sheet: 'Churn',
  cellRange: 'B2',
};

const SCANNED_LEASE = {
  documentId: 'doc-2',
  documentName: 'lease.pdf',
  version: 3,
  fromOcr: true,
  pageFrom: 2,
  pageTo: 2,
};

function question(overrides: Partial<TeamQuestion> = {}): TeamQuestion {
  return {
    id: 'q-1',
    title: 'Customer churn?',
    body: null,
    status: 'answered',
    createdAt: '2026-10-15T10:00:00Z',
    fromLenderAsk: false,
    messages: [
      {
        id: 'm-1',
        side: 'seller',
        body: 'Churn is under 5% and the lease runs to 2030',
        createdAt: '2026-10-16T10:00:00Z',
      },
    ],
    files: [],
    check: null,
    ...overrides,
  };
}

function check(overrides: Partial<SellerAnswerCheck> = {}): SellerAnswerCheck {
  return {
    id: 'check-1',
    question_id: 'q-1',
    message_id: 'm-1',
    status: 'checked',
    overall: 'contradicted',
    findings: [
      {
        claim: 'Churn is under 5%',
        verdict: 'contradicted',
        citations: [CHURN_SHEET],
      },
      {
        claim: 'The lease runs to 2030',
        verdict: 'unsupported',
        citations: [SCANNED_LEASE],
      },
    ],
    follow_up: 'Can you share the monthly churn report?',
    failure_reason: null,
    created_at: '2026-10-16T11:00:00Z',
    stale: false,
    readable: { 'doc-1': 1, 'doc-2': 3 },
    follow_up_sent_at: null,
    ...overrides,
  };
}

let container: HTMLDivElement;
let root: Root;

function render(questions: TeamQuestion[]) {
  act(() =>
    root.render(
      <NextIntlClientProvider locale={'en'} messages={messages}>
        <SellerRoomQuestions questions={questions} />
      </NextIntlClientProvider>,
    ),
  );
}

function button(label: string) {
  return [...container.querySelectorAll('button')].find(
    (candidate) => candidate.textContent === label,
  );
}

function sse(event: string, data: unknown) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function streamed() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(started) {
      controller = started;
    },
  });

  return {
    response: new Response(body, {
      headers: { 'content-type': 'text/event-stream' },
    }),
    async send(text: string) {
      await act(async () => {
        controller.enqueue(new TextEncoder().encode(text));
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    },
    async close() {
      await act(async () => {
        controller.close();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    },
    async fail(error: Error) {
      await act(async () => {
        controller.error(error);
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    },
  };
}

function rerender(questions: TeamQuestion[]) {
  render(questions);
}

function doneEvent(overrides: Partial<SellerAnswerCheck> = {}) {
  const {
    stale: _,
    readable: __,
    ...done
  } = check({
    id: 'check-2',
    created_at: '2026-10-16T12:00:00Z',
    ...overrides,
  });
  return { ...done, credits_used: 1, finished_at: '2026-10-16T12:01:00Z' };
}

async function startCheck(response: Response) {
  const fetch = vi.fn().mockResolvedValue(response);
  vi.stubGlobal('fetch', fetch);
  await act(async () => {
    button('Check against data room')!.click();
  });
  return fetch;
}

beforeEach(() => {
  server.forward.mockReset();
  server.ask.mockReset();
  server.refresh.mockReset();
  server.rpc.mockReset();
  server.rpc.mockResolvedValue({ data: null, error: null });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('checking a seller answer against the data room', () => {
  it('offers a check on the seller latest answer', () => {
    render([question()]);

    expect(button('Check against data room')).toBeDefined();
  });

  it('offers no check when the team wrote last', () => {
    render([
      question({
        messages: [
          ...question().messages,
          {
            id: 'm-2',
            side: 'internal',
            body: 'Thanks',
            createdAt: '2026-10-17T10:00:00Z',
          },
        ],
      }),
    ]);

    expect(button('Check against data room')).toBeUndefined();
  });

  it('offers no check on a blank seller answer', () => {
    render([
      question({
        messages: [{ ...question().messages[0]!, body: '   ' }],
      }),
    ]);

    expect(button('Check against data room')).toBeUndefined();
  });

  it('offers no check on a question the seller has not answered', () => {
    render([question({ status: 'open', messages: [] })]);

    expect(button('Check against data room')).toBeUndefined();
  });

  it('checks the latest answer, shows the result, and refreshes', async () => {
    render([question()]);
    const stream = streamed();
    const fetch = await startCheck(stream.response);

    expect(fetch).toHaveBeenCalledWith(
      '/api/ai/seller-answer-check',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(JSON.parse(fetch.mock.calls[0]![1].body as string)).toEqual({
      messageId: 'm-1',
      locale: 'en',
    });
    expect(container.textContent).toContain('Checking against the data room');
    expect(button('Check against data room')).toBeUndefined();

    const { stale: _, readable: __, ...done } = check();
    await stream.send(sse('progress', { kind: 'list_documents' }));
    await stream.send(
      sse('done', { ...done, credits_used: 1, finished_at: '' }),
    );
    await stream.close();

    expect(container.textContent).not.toContain(
      'Checking against the data room',
    );
    expect(container.textContent).toContain('Churn is under 5%');
    expect(server.refresh).toHaveBeenCalled();
  });

  it('says so when an attached file is still being processed', async () => {
    render([question()]);
    await startCheck(
      Response.json(
        { error: 'still processing', code: 'attachments_processing' },
        { status: 409 },
      ),
    );

    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'An attached file is still being processed. Check again in a few minutes.',
    );
    expect(button('Check against data room')).toBeDefined();
  });

  it('shows a refusal the stream sends', async () => {
    render([question()]);
    const stream = streamed();
    await startCheck(stream.response);
    await stream.send(sse('error', { error: 'lost', code: 'save_failed' }));
    await stream.close();

    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'The check finished but was not saved. Try again.',
    );
  });
});

describe('losing the connection mid-check', () => {
  it('says so and offers the check again when the request fails', async () => {
    render([question()]);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new TypeError('Failed to fetch')),
    );
    await act(async () => {
      button('Check against data room')!.click();
    });

    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'Lost connection. Try again.',
    );
    expect(button('Check against data room')).toBeDefined();
  });

  it('says so when the stream ends without a result', async () => {
    render([question()]);
    const stream = streamed();
    await startCheck(stream.response);
    await stream.send(sse('progress', { kind: 'working' }));
    await stream.close();

    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'Lost connection. Try again.',
    );
    expect(button('Check against data room')).toBeDefined();
  });
});

describe('telling failures apart', () => {
  it('says the connection was lost when the stream breaks mid-check', async () => {
    render([question()]);
    const stream = streamed();
    await startCheck(stream.response);
    await stream.send(sse('progress', { kind: 'working' }));
    await stream.fail(new TypeError('network error'));

    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'Lost connection. Try again.',
    );
    expect(button('Check against data room')).toBeDefined();
  });

  it('says the latest answer is shown when the seller wrote again', async () => {
    render([question()]);
    await startCheck(
      Response.json(
        { error: 'not latest', code: 'not_latest_answer' },
        { status: 409 },
      ),
    );

    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'The seller has written again. The latest answer is shown.',
    );
  });

  it('gives the generic message when a refusal is not JSON', async () => {
    render([question()]);
    await startCheck(new Response('<html>Bad gateway</html>', { status: 502 }));

    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'Something went wrong checking this answer. Try again.',
    );
  });

  it('stops the request and does not refresh once the panel is gone', async () => {
    render([question()]);
    const stream = streamed();
    const fetch = await startCheck(stream.response);
    const signal = (fetch.mock.calls[0]![1] as RequestInit).signal!;

    act(() => root.unmount());
    root = createRoot(container);
    await stream.close();

    expect(signal.aborted).toBe(true);
    expect(server.refresh).not.toHaveBeenCalled();
  });
});

describe('a bug while checking', () => {
  it('logs it, gives the generic message, and offers the check again', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    render([question()]);
    const stream = streamed();
    await startCheck(stream.response);
    await stream.send('this is not an event\n\n');
    await stream.close();

    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'Something went wrong checking this answer. Try again.',
    );
    expect(logged).toHaveBeenCalled();
    expect(container.textContent).not.toContain(
      'Checking against the data room',
    );
    expect(button('Check against data room')).toBeDefined();
    logged.mockRestore();
  });
});

describe('the result after a check finishes', () => {
  it('shows no citation chips until the refreshed check arrives', async () => {
    render([question()]);
    const stream = streamed();
    await startCheck(stream.response);
    await stream.send(sse('done', doneEvent()));
    await stream.close();

    const [first] = [...container.querySelectorAll('li[data-claim]')];
    expect(first!.textContent).toBe('ContradictedChurn is under 5%');
    expect(container.textContent).not.toContain('unavailable');

    rerender([
      question({
        check: check({ id: 'check-2', created_at: '2026-10-16T12:00:00Z' }),
      }),
    ]);

    expect(container.querySelector('li[data-claim]')!.textContent).toContain(
      'customers.xlsx v1, Churn!B2',
    );
  });

  it('keeps the finished check over an older one the page still has', async () => {
    render([
      question({ check: check({ stale: true, overall: 'consistent' }) }),
    ]);
    const stream = streamed();
    const fetch = vi.fn().mockResolvedValue(stream.response);
    vi.stubGlobal('fetch', fetch);
    await act(async () => {
      button('Re-check')!.click();
    });
    await stream.send(sse('done', doneEvent({ overall: 'unsupported' })));
    await stream.close();

    expect(container.querySelector('[data-overall]')?.textContent).toBe(
      'Unsupported',
    );
  });

  it.each([
    [
      { status: 'failed', failure_reason: 'too_long' },
      'The check ran too long and stopped. Try again.',
    ],
    [
      { status: 'credits_ran_out', failure_reason: null },
      'Not enough AI credits left this month.',
    ],
  ] as const)(
    'explains a check that ends as %o and offers another',
    async (ending, text) => {
      render([question()]);
      const stream = streamed();
      await startCheck(stream.response);
      await stream.send(
        sse(
          'done',
          doneEvent({
            ...ending,
            overall: null,
            findings: [],
            follow_up: null,
          }),
        ),
      );
      await stream.close();

      expect(container.textContent).toContain(text);
      expect(button('Check against data room')).toBeDefined();
    },
  );

  it('announces the check while it runs and the result when it lands', async () => {
    render([question()]);
    const stream = streamed();
    await startCheck(stream.response);

    expect(container.querySelector('[role="status"]')?.textContent).toBe(
      'Checking against the data room',
    );
    expect(
      container.querySelector('[data-answer-check] [aria-live="polite"]'),
    ).not.toBeNull();
  });
});

describe('asking the seller about the findings', () => {
  function field(label: string) {
    const target = [...container.querySelectorAll('label')].find(
      (candidate) => candidate.textContent === label,
    )!.htmlFor;
    return container.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      `[id="${target}"]`,
    )!;
  }

  it('opens the question prefilled with the drafted follow-up, editable before sending', async () => {
    render([question({ check: check() })]);
    server.ask.mockResolvedValueOnce({ ok: true, value: 'q-9' });
    await act(async () => {
      button('Ask the seller about this')!.click();
    });

    expect(field('Question for the seller').value).toBe(
      'Follow-up: Customer churn?',
    );
    expect(field('Details').value).toBe(
      'Can you share the monthly churn report?',
    );

    const details = field('Details');
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        'value',
      )!.set!.call(details, 'Please share the 2025 churn report.');
      details.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      button('Send to the seller room')!.click();
    });

    expect(server.ask).toHaveBeenCalledWith({
      dealId: 'deal-1',
      title: 'Follow-up: Customer churn?',
      body: 'Please share the 2025 churn report.',
    });
  });

  it('shortens a long original title so the follow-up title fits 300 characters', async () => {
    const long = 'Q'.repeat(400);
    render([question({ title: long, check: check() })]);
    await act(async () => {
      button('Ask the seller about this')!.click();
    });

    expect(field('Question for the seller').value).toBe(
      `Follow-up: ${'Q'.repeat(289)}`,
    );
  });

  it('says the follow-up was sent and stops offering it for that check', async () => {
    render([question({ check: check() })]);
    server.ask.mockResolvedValueOnce({ ok: true, value: 'q-9' });
    await act(async () => {
      button('Ask the seller about this')!.click();
    });
    await act(async () => {
      button('Send to the seller room')!.click();
    });

    expect(button('Send to the seller room')).toBeUndefined();
    expect(button('Ask the seller about this')).toBeUndefined();
    expect(
      container.querySelector('[data-answer-check]')!.textContent,
    ).toContain('Follow-up sent to the seller');
  });

  it('hides the follow-up a teammate already sent', () => {
    render([
      question({ check: check({ follow_up_sent_at: '2026-10-16T12:30:00Z' }) }),
    ]);

    expect(button('Ask the seller about this')).toBeUndefined();
    expect(
      container.querySelector('[data-answer-check]')!.textContent,
    ).toContain('Follow-up sent to the seller');
  });

  it('marks the check as followed up once the question is sent', async () => {
    render([question({ check: check() })]);
    server.ask.mockResolvedValueOnce({ ok: true, value: 'q-9' });
    await act(async () => {
      button('Ask the seller about this')!.click();
    });
    await act(async () => {
      button('Send to the seller room')!.click();
    });

    expect(server.rpc).toHaveBeenCalledWith(
      'mark_seller_answer_check_follow_up_sent',
      { p_check_id: 'check-1' },
    );
  });

  it('still says the follow-up was sent when marking it fails, and logs why', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failure = { code: 'ODB05', message: 'nope' };
    server.rpc.mockResolvedValueOnce({ data: null, error: failure });
    render([question({ check: check() })]);
    server.ask.mockResolvedValueOnce({ ok: true, value: 'q-9' });
    await act(async () => {
      button('Ask the seller about this')!.click();
    });
    await act(async () => {
      button('Send to the seller room')!.click();
    });

    expect(
      container.querySelector('[data-answer-check]')!.textContent,
    ).toContain('Follow-up sent to the seller');
    expect(button('Ask the seller about this')).toBeUndefined();
    expect(logged).toHaveBeenCalledWith(failure);
    logged.mockRestore();
  });

  it('keeps the follow-up hidden and the sent status shown when the page refreshes with the same check', async () => {
    render([question({ check: check() })]);
    server.ask.mockResolvedValueOnce({ ok: true, value: 'q-9' });
    await act(async () => {
      button('Ask the seller about this')!.click();
    });
    await act(async () => {
      button('Send to the seller room')!.click();
    });
    rerender([question({ check: check() })]);

    expect(button('Ask the seller about this')).toBeUndefined();
    expect(
      container.querySelector('[data-answer-check]')!.textContent,
    ).toContain('Follow-up sent to the seller');
  });

  it('offers the follow-up again for a newer check after one was sent', async () => {
    render([question({ check: check() })]);
    server.ask.mockResolvedValueOnce({ ok: true, value: 'q-9' });
    await act(async () => {
      button('Ask the seller about this')!.click();
    });
    await act(async () => {
      button('Send to the seller room')!.click();
    });
    rerender([
      question({
        check: check({ id: 'check-3', created_at: '2026-10-16T13:00:00Z' }),
      }),
    ]);

    expect(button('Ask the seller about this')).toBeDefined();
  });

  it('closes the prefilled question on cancel without sending', async () => {
    render([question({ check: check() })]);
    await act(async () => {
      button('Ask the seller about this')!.click();
    });
    act(() => button('Cancel')!.click());

    expect(button('Send to the seller room')).toBeUndefined();
    expect(button('Ask the seller about this')).toBeDefined();
    expect(server.ask).not.toHaveBeenCalled();
  });

  it('offers no follow-up from a stale check', () => {
    render([question({ check: check({ stale: true }) })]);

    expect(button('Ask the seller about this')).toBeUndefined();
  });

  it('offers no follow-up from a check of an earlier answer', () => {
    render([
      question({
        messages: [
          ...question().messages,
          {
            id: 'm-2',
            side: 'internal',
            body: 'Thanks',
            createdAt: '2026-10-17T10:00:00Z',
          },
        ],
        check: check(),
      }),
    ]);

    expect(button('Ask the seller about this')).toBeUndefined();
  });

  it('hides the follow-up while a check runs', async () => {
    render([question({ check: check({ stale: true }) })]);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(streamed().response));
    await act(async () => {
      button('Re-check')!.click();
    });

    expect(button('Ask the seller about this')).toBeUndefined();
  });

  it('offers no follow-up when the check drafted none', () => {
    render([
      question({ check: check({ overall: 'consistent', follow_up: null }) }),
    ]);

    expect(button('Ask the seller about this')).toBeUndefined();
  });
});

describe('the findings', () => {
  it('shows the overall result and each claim with its verdict and citations', () => {
    render([question({ check: check() })]);
    const panel = container.querySelector('[data-answer-check]')!;

    expect(panel.querySelector('[data-overall]')?.textContent).toBe(
      'Contradicted',
    );
    const claims = [...panel.querySelectorAll('li[data-claim]')];
    expect(
      claims.map((claim) => [
        claim.querySelector('[data-claim-text]')?.textContent,
        claim.querySelector('[data-verdict]')?.textContent,
      ]),
    ).toEqual([
      ['Churn is under 5%', 'Contradicted'],
      ['The lease runs to 2030', 'Unsupported'],
    ]);
    expect(claims[0]!.textContent).toContain('customers.xlsx v1, Churn!B2');
    expect(claims[1]!.textContent).toContain('lease.pdf v3, p. 2');
    expect(claims[1]!.textContent).toContain('From scan');
  });

  it('opens the cited place in the data room window', () => {
    const open = vi.fn();
    vi.stubGlobal('open', open);
    render([question({ check: check() })]);
    const chip = [
      ...container.querySelectorAll<HTMLButtonElement>('li[data-claim] button'),
    ].find(
      (candidate) => candidate.textContent === 'customers.xlsx v1, Churn!B2',
    )!;

    act(() => chip.click());

    expect(open).toHaveBeenCalledWith(
      '/deal-windows/acme/deal-1/data-room/view?doc=doc-1&sheet=Churn',
      'data-room-deal-1',
      'popup',
    );
  });

  it('marks citations on an unsupported claim as not evidence', () => {
    render([question({ check: check() })]);
    const [contradicted, unsupported] = [
      ...container.querySelectorAll('li[data-claim]'),
    ];

    expect(unsupported!.textContent).toContain('Read, not evidence');
    expect(contradicted!.textContent).not.toContain('Read, not evidence');
  });

  it.each([
    ['consistent', 'Consistent'],
    ['unsupported', 'Unsupported'],
    ['no_evidence', 'No evidence'],
    ['no_claims', 'Nothing to check'],
  ] as const)('names the %s result', (overall, label) => {
    render([question({ check: check({ overall, findings: [] }) })]);

    expect(container.querySelector('[data-overall]')?.textContent).toBe(label);
  });

  it('shows the drafted follow-up question to the seller', () => {
    render([question({ check: check() })]);

    expect(container.textContent).toContain(
      'Can you share the monthly churn report?',
    );
  });

  it('offers no new check while the latest check is current', () => {
    render([question({ check: check() })]);

    expect(button('Check against data room')).toBeUndefined();
    expect(button('Re-check')).toBeUndefined();
  });

  it('offers a re-check once the check is stale', async () => {
    render([question({ check: check({ stale: true }) })]);
    const fetch = vi.fn().mockResolvedValue(streamed().response);
    vi.stubGlobal('fetch', fetch);
    await act(async () => {
      button('Re-check')!.click();
    });

    expect(JSON.parse(fetch.mock.calls[0]![1].body as string)).toEqual({
      messageId: 'm-1',
      locale: 'en',
    });
  });

  it('shows a check that is still running without offering another', () => {
    render([
      question({
        check: check({ status: 'running', overall: null, findings: [] }),
      }),
    ]);

    expect(container.textContent).toContain('Checking against the data room');
    expect(button('Check against data room')).toBeUndefined();
  });

  it.each([
    ['failed', 'too_long', 'The check ran too long and stopped. Try again.'],
    ['failed', 'no_submit', 'The check ended without a result. Try again.'],
    ['failed', 'failed', 'The check failed. Try again.'],
    ['failed', 'interrupted', 'The check was interrupted. Try again.'],
    ['credits_ran_out', null, 'Not enough AI credits left this month.'],
  ] as const)(
    'explains a %s check (%s) and offers another',
    (status, failure_reason, text) => {
      render([
        question({
          check: check({ status, failure_reason, overall: null, findings: [] }),
        }),
      ]);

      expect(container.textContent).toContain(text);
      expect(button('Check against data room')).toBeDefined();
    },
  );
});

describe('forwarding a checked answer to the lender', () => {
  const routed = (overrides: Partial<SellerAnswerCheck>) =>
    question({ fromLenderAsk: true, check: check(overrides) });

  function warning() {
    return container.querySelector('[data-forward-warning]')?.textContent;
  }

  it.each([
    [
      'contradicted',
      'The data room check found this answer contradicts the documents. You can still send it.',
    ],
    [
      'unsupported',
      'The data room check could not confirm this answer from the documents. You can still send it.',
    ],
    [
      'no_evidence',
      'The data room check found no evidence for this answer. You can still send it.',
    ],
  ] as const)(
    'warns about a %s answer and still sends it',
    async (overall, text) => {
      render([routed({ overall })]);
      server.forward.mockResolvedValueOnce({ ok: true, value: undefined });

      expect(warning()).toBe(text);

      await act(async () => {
        button('Send to the lender')!.click();
      });

      expect(server.forward).toHaveBeenCalled();
    },
  );

  it('does not warn about a consistent answer', () => {
    render([routed({ overall: 'consistent' })]);

    expect(warning()).toBeUndefined();
  });

  it('does not warn when the check covers an earlier answer', () => {
    render([
      question({
        fromLenderAsk: true,
        messages: [
          ...question().messages,
          {
            id: 'm-2',
            side: 'seller',
            body: 'Churn is 7%',
            createdAt: '2026-10-17T10:00:00Z',
          },
        ],
        check: check({ stale: true }),
      }),
    ]);

    expect(warning()).toBeUndefined();
  });

  it('says when the check is out of date', () => {
    render([routed({ stale: true })]);

    expect(warning()).toBe(
      'The data room check found this answer contradicts the documents. You can still send it. This check is out of date.',
    );
  });
});
