// @vitest-environment jsdom
import { act, createRef } from 'react';

import { NextIntlClientProvider } from 'next-intl';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import messages from '../../../../messages/en.json';
import { sse, streamed } from '../_lib/sse-test-stream';
import { type DraftControl, LenderAskDraft } from './lender-ask-draft';
import { LenderRequestThread } from './lender-request-thread';
import {
  alerts,
  announced,
  attach,
  button,
  fakeServer,
  field,
  fields,
  linkTo,
  pageText,
  press,
  settle,
  type,
} from './lender-test-kit';

const rpc = vi.hoisted(() => vi.fn());
const sending = vi.hoisted(() => ({ settles: Promise.resolve() }));

vi.mock(
  'next/navigation',
  async () => (await import('./lender-test-kit')).navigation,
);
vi.mock('@odb/lender-rooms/asks/internal-actions.ts', async () => {
  const actions = (await import('./lender-test-kit')).fakeActions(
    'replyToAskAsInternal',
    'closeAskAsInternal',
    'promoteAskFile',
  );
  return {
    ...actions,
    replyToAskAsInternal: async (input: unknown) => {
      await sending.settles;
      return actions.replyToAskAsInternal(input);
    },
  };
});
vi.mock('@odb/lender-rooms/forms/internal-actions.ts', async () =>
  (await import('./lender-test-kit')).fakeActions(
    'returnCompletedForm',
    'replyToFormAsInternal',
    'closeFormAsInternal',
  ),
);
vi.mock('@odb/lender-rooms/esign/actions.ts', async () =>
  (await import('./lender-test-kit')).fakeActions(
    'requestFormSignature',
    'checkFormSignature',
    'cancelFormSignature',
  ),
);
vi.mock('@odb/lender-rooms/uploads/actions.ts', async () => {
  const actions = (await import('./lender-test-kit')).fakeActions(
    'beginUpload',
    'registerUpload',
    'cancelUpload',
  );
  return {
    ...actions,
    registerUpload: async (input: unknown) => {
      await sending.settles;
      return actions.registerUpload(input);
    },
  };
});
vi.mock('@odb/seller-rooms/questions/actions.ts', async () =>
  (await import('./lender-test-kit')).fakeActions(
    'askSeller',
    'askSellerAboutLenderAsk',
  ),
);
vi.mock('@odb/supabase/client', () => ({
  getSupabaseBrowserClient: () => ({
    rpc,
    storage: {
      from: () => ({ uploadToSignedUrl: async () => ({ error: null }) }),
    },
  }),
}));

const ROOM = '7d0f2c0e-6c0f-4f43-9c53-0d7a4c1f1a11';
const ASK = 'ask-1';
const DRAFT_WITH_AI = 'Draft a reply with AI';
const REDRAFT_WITH_AI = 'Redraft with AI';

const LEASE = {
  documentId: 'doc-lease',
  documentName: 'Lease.pdf',
  version: 2,
  fromOcr: false,
  pageFrom: 3,
  pageTo: 3,
};

function finished(overrides: Record<string, unknown> = {}) {
  return {
    id: 'draft-1',
    ask_id: ASK,
    requested_by: 'user-1',
    status: 'ready',
    body: 'Rent is $4,200 a month [Lease.pdf v2, p. 3].',
    citations: [LEASE],
    suggested_document_ids: ['doc-lease'],
    not_found: false,
    failure_reason: null,
    credits_used: 1,
    created_at: '2026-10-12T12:00:00.000Z',
    finished_at: '2026-10-12T12:01:00.000Z',
    ...overrides,
  };
}

const NOTHING_FOUND = finished({
  not_found: true,
  body: 'Nothing found.',
  citations: [],
  suggested_document_ids: [],
});

let container: HTMLDivElement;
let root: Root;
const fetchMock = vi.fn();

function render({
  kind = 'ask',
  status = 'open',
  canDraft = true,
}: {
  kind?: 'ask' | 'form';
  status?: 'open' | 'answered' | 'closed' | 'withdrawn';
  canDraft?: boolean;
} = {}) {
  act(() =>
    root.render(
      <NextIntlClientProvider locale={'en'} messages={messages}>
        <LenderRequestThread
          roomId={ROOM}
          privateFolderId={'own'}
          canDraft={canDraft}
          request={{
            kind,
            id: ASK,
            title: 'Rent roll for 2025',
            status,
            return_route: kind === 'form' ? 'upload' : null,
          }}
          thread={[]}
          fulfilmentFileIds={{}}
          packageFolders={[{ id: 'master', path: 'Lender package' }]}
          signatures={[]}
          faq={null}
        />
      </NextIntlClientProvider>,
    ),
  );
}

function buttonNames() {
  return [...container.querySelectorAll('button')].map((each) =>
    (each.textContent ?? '').trim(),
  );
}

async function holdSend() {
  let release!: () => void;
  sending.settles = new Promise((resolve) => {
    release = resolve;
  });
  await press('Send reply');
  return () => act(async () => release());
}

function composer() {
  return field('Reply').value;
}

function refuseDraft(code: string) {
  fetchMock.mockResolvedValueOnce(
    Response.json({ error: 'Refused', code }, { status: 409 }),
  );
}

function allowUploads() {
  fakeServer.values.beginUpload = { uploadId: 'u-1', path: 'p', token: 't' };
  fakeServer.values.registerUpload = ['doc-new'];
}

async function startDraft(name = DRAFT_WITH_AI) {
  const stream = streamed();
  fetchMock.mockResolvedValueOnce(stream.response);
  await press(name);
  return stream;
}

async function draftArrives(data: Record<string, unknown> = finished()) {
  const stream = await startDraft(
    buttonNames().includes(REDRAFT_WITH_AI) ? REDRAFT_WITH_AI : DRAFT_WITH_AI,
  );
  await stream.send(sse('progress', { kind: 'working' }));
  await stream.send(sse('done', data));
}

beforeEach(() => {
  fakeServer.reset();
  sending.settles = Promise.resolve();
  rpc.mockReset().mockResolvedValue({ data: null, error: null });
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('AI draft on a lender ask', () => {
  it('is offered on open and answered asks only', () => {
    render({ status: 'open' });
    expect(buttonNames()).toContain(DRAFT_WITH_AI);
    render({ status: 'answered' });
    expect(buttonNames()).toContain(DRAFT_WITH_AI);
    render({ status: 'closed' });
    expect(buttonNames()).not.toContain(DRAFT_WITH_AI);
    render({ status: 'withdrawn' });
    expect(buttonNames()).not.toContain(DRAFT_WITH_AI);
    render({ kind: 'form' });
    expect(buttonNames()).not.toContain(DRAFT_WITH_AI);
  });

  it('is not offered to a team member who cannot draft', () => {
    render({ canDraft: false });

    expect(buttonNames()).not.toContain(DRAFT_WITH_AI);
  });

  it('clears the closed notice when the ask reopens', async () => {
    render();
    const stream = await startDraft();
    render({ status: 'closed' });
    await stream.send(sse('done', finished()));
    render({ status: 'open' });

    expect(alerts()).toEqual([]);
    expect(buttonNames()).toContain(DRAFT_WITH_AI);
  });

  it('clears the only-labels notice when the reply is edited', async () => {
    render();
    await draftArrives();
    await type('Reply', ' [Lease.pdf v2, p. 3] ');
    await press('Send reply');
    await type('Reply', 'Rent is $4,200 a month [Lease.pdf v2, p. 3]');

    expect(alerts()).toEqual([]);
  });

  it('strips a label edited by hand before sending', async () => {
    render();
    await draftArrives();
    await type('Reply', 'Rent is due [Lease (signed).pdf v2].');
    await press('Send reply');

    expect(fakeServer.inputsTo('replyToAskAsInternal')).toEqual([
      { askId: ASK, body: 'Rent is due.', documentIds: [] },
    ]);
  });

  it('clears a closed refusal from the route once a reply reopens the request', async () => {
    render({ status: 'answered' });
    refuseDraft('ask_closed');
    await press(DRAFT_WITH_AI);
    expect(alerts()).toEqual([
      'This request is closed or withdrawn, so it gets no AI draft.',
    ]);
    expect(buttonNames()).toContain(DRAFT_WITH_AI);
    await type('Reply', 'Reopening this.');
    await press('Send reply');

    expect(alerts()).toEqual([]);
  });

  it('keeps the brackets of a reply typed after a drafted reply was sent', async () => {
    render();
    await draftArrives();
    await press('Send reply');
    await type('Reply', '[Lease.pdf v2]');
    await press('Send reply');

    expect(fakeServer.inputsTo('replyToAskAsInternal').at(-1)).toEqual({
      askId: ASK,
      body: '[Lease.pdf v2]',
      documentIds: [],
    });
  });

  it('fills a draft that lands after the send settled but before the page caught up', async () => {
    const control = createRef<DraftControl>();
    const filled = vi.fn();
    const show = (isSending: boolean) =>
      act(() =>
        root.render(
          <NextIntlClientProvider locale={'en'} messages={messages}>
            <LenderAskDraft
              ref={control}
              roomId={ROOM}
              ask={{ id: ASK, title: 'Rent roll for 2025', status: 'open' }}
              canDraft
              composerText={''}
              draftInComposer={null}
              repliesSent={0}
              isSending={isSending}
              onFill={filled}
            />
          </NextIntlClientProvider>,
        ),
      );
    show(false);
    const stream = await startDraft();
    show(true);
    act(() => control.current!.sendSettled());
    await stream.send(sse('done', finished()));
    show(false);

    expect(filled).toHaveBeenCalledTimes(1);
    expect(announced()).toEqual([]);
  });

  it('drops the confirmation of a seller question when the request closes', async () => {
    render();
    await draftArrives(NOTHING_FOUND);
    await press('Ask the seller about this');
    await press('Send to the seller room');
    render({ status: 'closed' });

    expect(announced()).not.toContain('Asked in the seller room');
    expect(alerts()).toContain(
      'This request is closed, so it gets no AI draft.',
    );
  });

  it('asks the draft route for this ask in the page locale', async () => {
    render();
    await draftArrives();

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/ai/lender-ask-draft',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ askId: ASK, locale: 'en' }),
      }),
    );
  });

  it('fills an empty composer with a ready draft', async () => {
    render();
    await draftArrives();

    expect(composer()).toBe('Rent is $4,200 a month [Lease.pdf v2, p. 3].');
  });

  it('asks before replacing text already in the composer', async () => {
    render();
    await type('Reply', 'My own words');
    await draftArrives();

    expect(composer()).toBe('My own words');
    await press('Replace with the draft');
    expect(composer()).toBe('Rent is $4,200 a month [Lease.pdf v2, p. 3].');
  });

  it('keeps the typed text and discards the draft when told to', async () => {
    render();
    await type('Reply', 'My own words');
    await draftArrives();
    await press('Keep my reply');

    expect(composer()).toBe('My own words');
    expect(buttonNames()).not.toContain('Replace with the draft');
    expect(rpc).toHaveBeenCalledWith('mark_lender_ask_ai_draft', {
      p_draft_id: 'draft-1',
      p_status: 'discarded',
    });
  });

  it('sends the draft without citation labels and marks it used', async () => {
    render();
    await draftArrives();
    await press('Send reply');

    expect(fakeServer.inputsTo('replyToAskAsInternal')).toEqual([
      { askId: ASK, body: 'Rent is $4,200 a month.', documentIds: [] },
    ]);
    expect(rpc).toHaveBeenCalledWith('mark_lender_ask_ai_draft', {
      p_draft_id: 'draft-1',
      p_status: 'used',
    });
  });

  it('still sends when marking the draft fails, and logs why', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failure = { code: '23514', message: 'only a ready draft is marked' };
    rpc.mockResolvedValueOnce({ data: null, error: failure });
    render();
    await draftArrives();
    await press('Send reply');

    expect(fakeServer.inputsTo('replyToAskAsInternal')).toHaveLength(1);
    expect(composer()).toBe('');
    expect(logged).toHaveBeenCalledWith(failure);
    logged.mockRestore();
  });

  it('marks the draft discarded when the composer is cleared', async () => {
    render();
    await draftArrives();
    await type('Reply', '');

    expect(rpc).toHaveBeenCalledWith('mark_lender_ask_ai_draft', {
      p_draft_id: 'draft-1',
      p_status: 'discarded',
    });
  });

  it('sends a typed reply with its brackets when no draft was filled', async () => {
    render();
    await type('Reply', 'See [Lease.pdf v2, p. 3]');
    await press('Send reply');

    expect(fakeServer.inputsTo('replyToAskAsInternal')).toEqual([
      { askId: ASK, body: 'See [Lease.pdf v2, p. 3]', documentIds: [] },
    ]);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('replaces an untouched draft on redraft and discards the old one', async () => {
    render();
    await draftArrives();
    await draftArrives(finished({ id: 'draft-2', body: 'Second draft.' }));

    expect(composer()).toBe('Second draft.');
    expect(rpc).toHaveBeenCalledWith('mark_lender_ask_ai_draft', {
      p_draft_id: 'draft-1',
      p_status: 'discarded',
    });
  });

  it('asks before a redraft overwrites edits to the draft', async () => {
    render();
    await draftArrives();
    await type('Reply', 'Rent is $4,200 a month, paid quarterly.');
    await draftArrives(finished({ id: 'draft-2', body: 'Second draft.' }));

    expect(composer()).toBe('Rent is $4,200 a month, paid quarterly.');
    expect(rpc).not.toHaveBeenCalled();
    await press('Replace with the draft');
    expect(composer()).toBe('Second draft.');
    expect(rpc).toHaveBeenCalledWith('mark_lender_ask_ai_draft', {
      p_draft_id: 'draft-1',
      p_status: 'discarded',
    });
  });

  it('links the files the draft suggests attaching', async () => {
    render();
    await draftArrives();

    expect(linkTo('Download Lease.pdf')).toContain('doc-lease');
    expect(pageText()).toContain('Lease.pdf');
  });

  it('offers to ask the seller, prefilled with the ask title, when the documents hold no answer', async () => {
    render();
    await type('Reply', 'Draft in progress');
    await draftArrives(NOTHING_FOUND);

    expect(composer()).toBe('Draft in progress');
    expect(pageText()).toContain('The documents do not answer this request');
    await press('Ask the seller about this');
    expect(field('Question for the seller').value).toBe('Rent roll for 2025');
    await press('Cancel');
    expect(() => field('Question for the seller')).toThrow();
  });

  it('discards the draft and says so when the ask closed while drafting', async () => {
    render();
    const stream = await startDraft();
    render({ status: 'closed' });
    await stream.send(sse('done', finished()));

    expect(composer()).toBe('');
    expect(rpc).toHaveBeenCalledWith('mark_lender_ask_ai_draft', {
      p_draft_id: 'draft-1',
      p_status: 'discarded',
    });
    expect(alerts()).toContain(
      'This request is closed, so it gets no AI draft.',
    );
  });

  it.each([
    [
      finished({ status: 'credits_ran_out', body: null }),
      'Your team is out of AI credits, so there is no draft.',
    ],
    [
      finished({ status: 'failed', failure_reason: 'failed', body: null }),
      'The AI could not draft a reply. Try again.',
    ],
  ])(
    'says why there is no draft and leaves the composer alone',
    async (data, message) => {
      render();
      await type('Reply', 'Mine');
      await draftArrives(data);

      expect(composer()).toBe('Mine');
      expect(alerts()).toContain(message);
    },
  );

  it('shows the refusal the route gives', async () => {
    render();
    refuseDraft('already_running');
    await press(DRAFT_WITH_AI);

    expect(alerts()).toContain('A draft of this request is already running.');
  });

  it('falls back to the generic message for a code it does not know', async () => {
    render();
    refuseDraft('brand_new_refusal');
    await press(DRAFT_WITH_AI);

    expect(alerts()).toContain('The draft could not be made. Try again.');
  });

  it('hides the draft button while a draft waits on the replace question', async () => {
    render();
    await type('Reply', 'My own words');
    await draftArrives();

    expect(buttonNames()).toContain('Replace with the draft');
    expect(buttonNames()).not.toContain(DRAFT_WITH_AI);
    expect(buttonNames()).not.toContain(REDRAFT_WITH_AI);
  });

  it('hides the draft button while the ask-the-seller offer is open', async () => {
    render();
    await draftArrives(NOTHING_FOUND);

    expect(buttonNames()).toContain('Ask the seller about this');
    expect(buttonNames()).not.toContain(DRAFT_WITH_AI);
  });

  it('asks before filling a draft that lands after a reply was sent', async () => {
    render();
    const stream = await startDraft();
    await type('Reply', 'Sent by hand while drafting');
    await press('Send reply');
    await stream.send(sse('done', finished()));

    expect(composer()).toBe('');
    expect(buttonNames()).toContain('Replace with the draft');
  });

  it('locks the reply and the draft button while a reply is sending', async () => {
    render();
    await draftArrives();
    const finishSend = await holdSend();

    expect((field('Reply') as HTMLTextAreaElement).readOnly).toBe(true);
    expect(button(REDRAFT_WITH_AI).disabled).toBe(true);

    await finishSend();
    expect((field('Reply') as HTMLTextAreaElement).readOnly).toBe(false);
    expect(button(DRAFT_WITH_AI).disabled).toBe(false);
  });

  it('unlocks the reply when the send is refused', async () => {
    render();
    await type('Reply', 'Mine');
    fakeServer.refusal = 'Not now';
    await press('Send reply');

    expect((field('Reply') as HTMLTextAreaElement).readOnly).toBe(false);
  });

  it('unlocks the reply when the send crashes', async () => {
    render();
    await type('Reply', 'Mine');
    fakeServer.crashing = ['replyToAskAsInternal'];
    await press('Send reply');

    expect((field('Reply') as HTMLTextAreaElement).readOnly).toBe(false);
  });

  it('holds a redraft that lands while a reply is sending, then asks', async () => {
    render();
    await draftArrives();
    const stream = await startDraft(REDRAFT_WITH_AI);
    const finishSend = await holdSend();
    await stream.send(
      sse('done', finished({ id: 'draft-2', body: 'Second draft.' })),
    );
    expect(composer()).toBe('Rent is $4,200 a month [Lease.pdf v2, p. 3].');
    expect(rpc).not.toHaveBeenCalled();
    expect(announced()).toContain(
      'The draft is ready. It appears once your reply is sent.',
    );

    await finishSend();
    expect(composer()).toBe('');
    expect(rpc.mock.calls).toEqual([
      ['mark_lender_ask_ai_draft', { p_draft_id: 'draft-1', p_status: 'used' }],
    ]);
    await press('Replace with the draft');
    expect(composer()).toBe('Second draft.');
  });

  it('fills a held redraft when the send is refused and the draft is untouched', async () => {
    render();
    await draftArrives();
    const stream = await startDraft(REDRAFT_WITH_AI);
    fakeServer.refusal = 'Not now';
    const finishSend = await holdSend();
    await stream.send(
      sse('done', finished({ id: 'draft-2', body: 'Second draft.' })),
    );
    await finishSend();

    expect(composer()).toBe('Second draft.');
    expect(rpc.mock.calls).toEqual([
      [
        'mark_lender_ask_ai_draft',
        { p_draft_id: 'draft-1', p_status: 'discarded' },
      ],
    ]);
  });

  it('does not replace the reply with a draft while it is sending', async () => {
    render();
    await type('Reply', 'My own words');
    await draftArrives();
    const finishSend = await holdSend();

    expect(button('Replace with the draft').disabled).toBe(true);
    await finishSend();
    await press('Replace with the draft');
    expect(composer()).toBe('Rent is $4,200 a month [Lease.pdf v2, p. 3].');
  });

  it('never marks a not-found draft, even when the ask closed while drafting', async () => {
    render();
    const stream = await startDraft();
    render({ status: 'closed' });
    await stream.send(sse('done', NOTHING_FOUND));

    expect(rpc).not.toHaveBeenCalled();
    expect(alerts()).toContain(
      'This request is closed, so it gets no AI draft.',
    );
  });

  it('drops a draft waiting on the replace question when the ask closes', async () => {
    render();
    await type('Reply', 'My own words');
    await draftArrives();
    render({ status: 'closed' });

    expect(buttonNames()).not.toContain('Replace with the draft');
    expect(composer()).toBe('My own words');
    expect(rpc.mock.calls).toEqual([
      [
        'mark_lender_ask_ai_draft',
        { p_draft_id: 'draft-1', p_status: 'discarded' },
      ],
    ]);
    expect(alerts()).toContain(
      'This request is closed, so it gets no AI draft.',
    );
  });

  it('drops the ask-the-seller offer when the ask closes', async () => {
    render();
    await draftArrives(NOTHING_FOUND);
    render({ status: 'closed' });

    expect(buttonNames()).not.toContain('Ask the seller about this');
    expect(rpc).not.toHaveBeenCalled();
    expect(alerts()).toContain(
      'This request is closed, so it gets no AI draft.',
    );
  });

  it('drops the open seller question when the ask closes', async () => {
    render();
    await draftArrives(NOTHING_FOUND);
    await press('Ask the seller about this');
    render({ status: 'closed' });

    expect(fields('Question for the seller')).toEqual([]);
    expect(alerts()).toContain(
      'This request is closed, so it gets no AI draft.',
    );
  });

  it('says the ask was withdrawn when it was withdrawn while drafting', async () => {
    render();
    const stream = await startDraft();
    render({ status: 'withdrawn' });
    await stream.send(sse('done', finished()));

    expect(alerts()).toEqual([
      'This request was withdrawn, so it gets no AI draft.',
    ]);
  });

  it('marks the draft used, not discarded, when the ask closes while it is sending', async () => {
    render();
    await draftArrives();
    const finishSend = await holdSend();
    render({ status: 'closed' });
    await finishSend();

    expect(rpc.mock.calls).toEqual([
      ['mark_lender_ask_ai_draft', { p_draft_id: 'draft-1', p_status: 'used' }],
    ]);
  });

  it('brings the draft button back when the seller offer is dismissed', async () => {
    render();
    await draftArrives(NOTHING_FOUND);
    await press('Dismiss');

    expect(buttonNames()).not.toContain('Ask the seller about this');
    expect(buttonNames()).toContain(DRAFT_WITH_AI);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('keeps the confirmation after asking the seller', async () => {
    render();
    await draftArrives(NOTHING_FOUND);
    await press('Ask the seller about this');
    await press('Send to the seller room');

    expect(fakeServer.inputsTo('askSellerAboutLenderAsk')).toEqual([
      { lenderAskId: ASK, title: 'Rent roll for 2025', body: '' },
    ]);
    expect(announced()).toContain('Asked in the seller room');
  });

  it('offers another draft once the seller was asked, closing that form', async () => {
    render();
    await draftArrives(NOTHING_FOUND);
    await press('Ask the seller about this');
    expect(buttonNames()).not.toContain(DRAFT_WITH_AI);
    await press('Send to the seller room');
    await draftArrives();

    expect(fields('Question for the seller')).toEqual([]);
    expect(composer()).toBe('Rent is $4,200 a month [Lease.pdf v2, p. 3].');
  });

  it('says nothing when the page goes away and the stream rejects', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    render();
    fetchMock.mockImplementationOnce(
      async (_url: string, { signal }: { signal: AbortSignal }) =>
        new Response(
          new ReadableStream({
            start: (controller) =>
              signal.addEventListener('abort', () =>
                controller.error(signal.reason),
              ),
          }),
        ),
    );
    await press(DRAFT_WITH_AI);
    act(() => root.unmount());
    await settle();

    expect(logged).not.toHaveBeenCalled();
    logged.mockRestore();
    root = createRoot(container);
  });

  it('strips every label pasted back after the composer was cleared', async () => {
    render();
    await draftArrives();
    await type('Reply', '');
    await type(
      'Reply',
      'My words [Lease.pdf v2, p. 3] and [Other.pdf v1, p. 9].',
    );
    await press('Send reply');

    expect(fakeServer.inputsTo('replyToAskAsInternal')).toEqual([
      {
        askId: ASK,
        body: 'My words and.',
        documentIds: [],
      },
    ]);
  });

  it('does not send, or upload, when only draft labels are left', async () => {
    allowUploads();
    render();
    await draftArrives();
    await type('Reply', ' [Lease.pdf v2, p. 3] ');
    await attach('Attach files', 'rent-roll-2026.pdf');
    await settle();
    await press('Send reply');
    await settle();

    expect(fakeServer.inputsTo('registerUpload')).toEqual([]);
    expect(fakeServer.inputsTo('replyToAskAsInternal')).toEqual([]);
    expect(alerts()).toContain(
      'Only citation labels are left, and they are removed before sending. Write a reply first.',
    );
  });

  it('holds a redraft that lands while the attached files are uploading, then asks', async () => {
    allowUploads();
    render();
    await draftArrives();
    await attach('Attach files', 'rent-roll-2026.pdf');
    await settle();
    const stream = await startDraft(REDRAFT_WITH_AI);
    const finishUpload = await holdSend();
    await stream.send(
      sse('done', finished({ id: 'draft-2', body: 'Second draft.' })),
    );
    expect(composer()).toBe('Rent is $4,200 a month [Lease.pdf v2, p. 3].');
    expect((field('Reply') as HTMLTextAreaElement).readOnly).toBe(true);

    await finishUpload();
    await settle();
    expect(fakeServer.inputsTo('replyToAskAsInternal')).toEqual([
      { askId: ASK, body: 'Rent is $4,200 a month.', documentIds: ['doc-new'] },
    ]);
    expect(rpc.mock.calls).toEqual([
      ['mark_lender_ask_ai_draft', { p_draft_id: 'draft-1', p_status: 'used' }],
    ]);
    await press('Replace with the draft');
    expect(composer()).toBe('Second draft.');
  });

  it('sends a draft left in the reply of a closed ask and marks it used', async () => {
    render();
    await draftArrives();
    render({ status: 'closed' });
    await press('Send reply');

    expect(fakeServer.inputsTo('replyToAskAsInternal')).toHaveLength(1);
    expect(rpc.mock.calls).toEqual([
      ['mark_lender_ask_ai_draft', { p_draft_id: 'draft-1', p_status: 'used' }],
    ]);
  });

  it.each([
    ['closed', 'This request is closed. Sending your reply reopens it.'],
    ['withdrawn', 'This request was withdrawn. Sending your reply reopens it.'],
  ] as const)(
    'keeps the draft in the reply of a %s ask and says sending reopens it',
    async (status, message) => {
      render();
      await draftArrives();
      render({ status });

      expect(composer()).toBe('Rent is $4,200 a month [Lease.pdf v2, p. 3].');
      expect(rpc).not.toHaveBeenCalled();
      expect(announced()).toContain(message);
    },
  );

  it('discards a draft left in the reply of a closed ask when it is cleared', async () => {
    render();
    await draftArrives();
    render({ status: 'closed' });
    await type('Reply', '');

    expect(rpc.mock.calls).toEqual([
      [
        'mark_lender_ask_ai_draft',
        { p_draft_id: 'draft-1', p_status: 'discarded' },
      ],
    ]);
  });

  it('discards a draft left in the reply of a closed ask when the user leaves', async () => {
    render();
    await draftArrives();
    render({ status: 'closed' });
    act(() => root.unmount());
    root = createRoot(container);

    expect(rpc.mock.calls).toEqual([
      [
        'mark_lender_ask_ai_draft',
        { p_draft_id: 'draft-1', p_status: 'discarded' },
      ],
    ]);
  });

  it('leaves the draft of an open ask unmarked when the user leaves', async () => {
    render();
    await draftArrives();
    act(() => root.unmount());
    root = createRoot(container);

    expect(rpc).not.toHaveBeenCalled();
  });

  it('only marks the draft used when the user leaves a closed ask mid-send', async () => {
    render();
    await draftArrives();
    render({ status: 'closed' });
    const finishSend = await holdSend();
    act(() => root.unmount());
    root = createRoot(container);
    await finishSend();

    expect(rpc.mock.calls).toEqual([
      ['mark_lender_ask_ai_draft', { p_draft_id: 'draft-1', p_status: 'used' }],
    ]);
  });

  it('hides the draft button while a second seller question has text', async () => {
    render();
    await draftArrives(NOTHING_FOUND);
    await press('Ask the seller about this');
    await press('Send to the seller room');
    expect(buttonNames()).toContain(DRAFT_WITH_AI);

    await type('Details', 'One more thing');
    expect(buttonNames()).not.toContain(DRAFT_WITH_AI);
    await type('Details', '');
    expect(buttonNames()).toContain(DRAFT_WITH_AI);
  });

  it.each([
    ['closed', 'This request is closed. Sending your reply reopens it.'],
    ['withdrawn', 'This request was withdrawn. Sending your reply reopens it.'],
  ] as const)(
    'says sending reopens a %s ask once a reply is typed by hand',
    async (status, message) => {
      render({ status });
      expect(announced()).not.toContain(message);
      await type('Reply', 'My own words');
      expect(announced()).toContain(message);
    },
  );

  it('removes the escaped labels of a document with brackets in its name', async () => {
    render();
    await draftArrives(
      finished({
        body: 'Rent is due [Lease (final).pdf v2, p. 3] monthly [Lease (final).pdf v2].',
        citations: [{ ...LEASE, documentName: 'Lease [final].pdf' }],
      }),
    );
    await press('Send reply');

    expect(fakeServer.inputsTo('replyToAskAsInternal')).toEqual([
      { askId: ASK, body: 'Rent is due monthly.', documentIds: [] },
    ]);
  });

  it('shows a stream error by its code', async () => {
    render();
    const stream = await startDraft();
    await stream.send(sse('error', { error: 'x', code: 'save_failed' }));

    expect(alerts()).toContain('The draft could not be saved. Try again.');
  });

  it.each([
    [
      'the request never reaches the server',
      () => fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch')),
    ],
    [
      'the refusal is not JSON',
      () =>
        fetchMock.mockResolvedValueOnce(
          new Response('<html>Bad gateway</html>', { status: 502 }),
        ),
    ],
  ])('says the connection dropped when %s', async (_, arrange) => {
    render();
    arrange();
    await press(DRAFT_WITH_AI);

    expect(alerts()).toContain(
      'The connection dropped before the draft finished. Try again.',
    );
  });

  it('says the connection dropped when the stream ends without a draft', async () => {
    render();
    const stream = await startDraft();
    await stream.close();

    expect(alerts()).toContain(
      'The connection dropped before the draft finished. Try again.',
    );
  });

  it('logs an unexpected failure and shows a generic message', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failure = new Error('boom');
    render();
    fetchMock.mockRejectedValueOnce(failure);
    await press(DRAFT_WITH_AI);

    expect(logged).toHaveBeenCalledWith(failure);
    expect(alerts()).toContain('The draft could not be made. Try again.');
    logged.mockRestore();
  });

  it('stops the draft request when the page goes away', async () => {
    render();
    await startDraft();
    const { signal } = fetchMock.mock.calls[0]![1] as RequestInit;

    expect(signal!.aborted).toBe(false);
    act(() => root.unmount());
    expect(signal!.aborted).toBe(true);
    root = createRoot(container);
  });
});
