import { createClient, type SupabaseClient } from '@supabase/supabase-js';

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import {
  fakeAiProvider,
  type ReceivedAiCall,
} from '../../../../../../packages/workflows/test-support/fake-ai-provider';
import {
  appendDealEvent,
  provisionAccount,
  seedDeal,
  type IntegrationAccount,
} from '../../../../../../packages/workflows/test-support/integration-harness';

const world = vi.hoisted(() => ({
  client: null as unknown as SupabaseClient,
  adminCrashes: false,
  saveRefused: false,
}));

vi.mock('@odb/supabase/server', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('@odb/supabase/server')>();
  return {
    ...original,
    getSupabaseServerClient: () => world.client,
    getSupabaseServerAdminClient: () => {
      if (world.adminCrashes) {
        world.adminCrashes = false;
        throw new Error('The admin client is down');
      }
      const admin = original.getSupabaseServerAdminClient();
      if (!world.saveRefused) {
        return admin;
      }
      world.saveRefused = false;
      return Object.assign(Object.create(admin), {
        from: (table: 'deal_ai_question') => ({
          update: (values: object) =>
            admin
              .from(table)
              .update({ ...values, no_such_column: true } as object),
        }),
      });
    },
  };
});

import { POST } from './route';

let team: IntegrationAccount;
let unconnected: IntegrationAccount;
let dealId: string;
let provider: Awaited<ReturnType<typeof fakeAiProvider>>;
let script: (index: number) => unknown;
const cim = crypto.randomUUID();
const usage = { prompt_tokens: 12, completion_tokens: 5 };

function toolTurn(name: string, input: unknown) {
  return {
    choices: [
      {
        finish_reason: 'tool_calls',
        message: {
          content: null,
          tool_calls: [
            {
              id: 'call-0',
              type: 'function',
              function: { name, arguments: JSON.stringify(input) },
            },
          ],
        },
      },
    ],
    usage,
  };
}

function textTurn(text: string) {
  return {
    choices: [{ finish_reason: 'stop', message: { content: text } }],
    usage,
  };
}

function scripted(...turns: unknown[]) {
  script = (index) => turns[index];
}

function sentMessages(call: ReceivedAiCall) {
  return call.body.messages;
}

function post(body: Record<string, unknown>) {
  return POST(
    new Request('http://localhost/api/ai/deal-question', {
      method: 'POST',
      body: JSON.stringify({ locale: 'en', ...body }),
    }),
  );
}

async function threadsIn(deal: string) {
  const { data } = await team.admin
    .from('deal_ai_thread')
    .select('id')
    .eq('deal_id', deal)
    .order('id')
    .throwOnError();
  return data;
}

async function questionsIn(deal: string) {
  const { data } = await team.admin
    .from('deal_ai_question')
    .select('id')
    .eq('deal_id', deal)
    .throwOnError();
  return data;
}

type Event = { event: string; data: unknown };

async function events(response: Response): Promise<Event[]> {
  return (await response.text())
    .split('\n\n')
    .filter((block) => block !== '')
    .map((block) => {
      const [event, data] = block.split('\n');
      return {
        event: event!.replace('event: ', ''),
        data: JSON.parse(data!.replace('data: ', '')),
      };
    });
}

async function savedQuestion(id: string) {
  const { data } = await team.admin
    .from('deal_ai_question')
    .select('*')
    .eq('id', id)
    .single()
    .throwOnError();
  return data;
}

async function newThread() {
  const { data } = await team.admin
    .from('deal_ai_thread')
    .insert({ deal_id: dealId })
    .select('id')
    .single()
    .throwOnError();
  return data.id as string;
}

async function finishedQuestion(
  threadId: string,
  question: string,
  answer: string,
  status: 'answered' | 'failed' = 'answered',
) {
  await team.admin
    .from('deal_ai_question')
    .insert({
      thread_id: threadId,
      deal_id: dealId,
      asked_by: team.userId,
      question,
      answer,
      status,
      finished_at: new Date().toISOString(),
    })
    .throwOnError();
}

beforeAll(async () => {
  process.env.ODB_STACK = 'local';
  process.env.ODB_ALLOW_PRIVATE_AI_URL = '1';
  team = await provisionAccount();
  unconnected = await provisionAccount();
  provider = await fakeAiProvider({
    status: 200,
    body: null,
    answer: () => script(provider.received.length - 1),
  });
  await team.user
    .rpc('save_llm_endpoint', {
      p_account_id: team.accountId,
      p_provider: 'openai_compatible',
      p_model: 'team-chat',
      p_base_url: provider.baseUrl,
      p_api_key: 'sk-vault',
      p_embedding_model: 'team-embed',
      p_input_price_per_mtok: 2,
      p_cached_input_price_per_mtok: 1,
      p_output_price_per_mtok: 4,
    })
    .throwOnError();
  await team.admin
    .from('outreach_setting')
    .insert({
      account_id: team.accountId,
      daily_cap: 10,
      ai_monthly_credit_cap: 10000,
    })
    .throwOnError();
  dealId = await seedDeal(team.admin, team.accountId, team.userId, {
    description: 'Acme Plumbing',
  });
  const { data: folder } = await team.admin
    .from('dr_folder')
    .insert({ account_id: team.accountId, deal_id: dealId, name: 'Diligence' })
    .select('id')
    .single()
    .throwOnError();
  await appendDealEvent(team.admin, {
    dealId,
    aggregateType: 'dr_document',
    aggregateId: cim,
    eventType: 'dr_document.added',
    payload: {
      folder_id: folder.id,
      name: 'cim.pdf',
      storage_path: `deal/${dealId}/${cim}`,
      version: 1,
    },
  });
  await team.admin
    .from('document_segment')
    .insert({
      account_id: team.accountId,
      deal_id: dealId,
      dr_document_id: cim,
      document_version: 1,
      segment_index: 0,
      kind: 'page',
      page_from: 1,
      page_to: 1,
      text: 'Revenue was 1.4 million with an EBITDA addback.',
      from_ocr: false,
      content_hash: `${cim}-0`,
    })
    .throwOnError();
});

beforeEach(async () => {
  world.client = team.user;
  world.adminCrashes = false;
  world.saveRefused = false;
  provider.received.length = 0;
  provider.reply.delayMs = 0;
  await team.admin
    .from('deal_ai_question')
    .update({ status: 'failed', finished_at: new Date().toISOString() })
    .eq('asked_by', team.userId)
    .eq('status', 'running')
    .throwOnError();
  await team.admin
    .from('outreach_setting')
    .update({ ai_monthly_credit_cap: 10000 })
    .eq('account_id', team.accountId)
    .throwOnError();
});

afterAll(async () => {
  provider.close();
  delete process.env.ODB_STACK;
  delete process.env.ODB_ALLOW_PRIVATE_AI_URL;
  for (const account of [team, unconnected]) {
    await account.admin.from('accounts').delete().eq('id', account.accountId);
    await account.cleanup();
  }
});

describe('POST /api/ai/deal-question', () => {
  it('streams progress, then the answered question it saved in a new thread', async () => {
    scripted(
      toolTurn('search_documents', { query: 'EBITDA' }),
      textTurn('Revenue was 1.4 million [cim.pdf v1, p. 1].'),
    );

    const response = await post({ dealId, question: 'What was revenue?' });

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    const [progress, done, ...rest] = await events(response);
    expect(rest).toEqual([]);
    expect(progress).toEqual({
      event: 'progress',
      data: { kind: 'search', query: 'EBITDA' },
    });
    const row = done!.data as { id: string; thread_id: string };
    expect(done!.event).toBe('done');
    const saved = await savedQuestion(row.id);
    expect(row).toEqual({
      id: saved.id,
      thread_id: saved.thread_id,
      question: saved.question,
      answer: saved.answer,
      status: saved.status,
      citations: saved.citations,
      parts: saved.parts,
      credits_used: saved.credits_used,
      created_at: saved.created_at,
      finished_at: saved.finished_at,
    });
    expect(saved).toMatchObject({
      deal_id: dealId,
      asked_by: team.userId,
      question: 'What was revenue?',
      status: 'answered',
      answer: 'Revenue was 1.4 million [cim.pdf v1, p. 1].',
      citations: [
        {
          documentId: cim,
          documentName: 'cim.pdf',
          version: 1,
          pageFrom: 1,
          pageTo: 1,
          fromOcr: false,
        },
      ],
      steps: [
        {
          tool: 'search_documents',
          input: { query: 'EBITDA' },
          isError: false,
        },
      ],
      model: 'team-chat',
      credits_used: 2 * ((12 * 2 + 5 * 4) / 1e4),
      parts: [],
    });
    expect(saved.finished_at).not.toBeNull();
    const { data: thread } = await team.admin
      .from('deal_ai_thread')
      .select('deal_id')
      .eq('id', row.thread_id)
      .single()
      .throwOnError();
    expect(thread.deal_id).toBe(dealId);
  });

  it('saves the cards an answer shows with their searchable text and sends them when done', async () => {
    scripted(
      toolTurn('show_document', { document_id: cim, page: 1 }),
      textTurn('Revenue is on the first page.\n[[figure 1]]'),
    );

    const [progress, done] = await events(
      await post({ dealId, question: 'Where is revenue?' }),
    );

    const part = {
      id: 1,
      kind: 'document',
      v: 1,
      documentId: cim,
      documentName: 'cim.pdf',
      version: 1,
      page: 1,
    };
    expect(progress).toEqual({
      event: 'progress',
      data: { kind: 'show_document' },
    });
    const row = done!.data as { id: string; parts: unknown };
    expect(row.parts).toEqual([part]);
    expect(await savedQuestion(row.id)).toMatchObject({
      answer: 'Revenue is on the first page.\n[[figure 1]]',
      parts: [part],
      parts_text: 'Document: cim.pdf (page 1)',
    });
  });

  it("asks about the deal by its name, in the asker's locale", async () => {
    scripted(textTurn('Nothing found.'));

    await events(await post({ dealId, question: 'What was revenue?' }));

    const system = sentMessages(provider.received[0]!)[0]!;
    expect(system.content).toContain('Acme Plumbing');
    expect(system.content).toContain('English');
  });

  it("follows up on the thread's earlier answered questions, in order", async () => {
    const threadId = await newThread();
    await finishedQuestion(threadId, 'Who owns it?', 'The founder.');
    await finishedQuestion(threadId, 'Broken?', 'boom', 'failed');
    await finishedQuestion(threadId, 'Since when?', 'Since 2004.');
    scripted(textTurn('Nothing found.'));

    const [done] = await events(
      await post({ dealId, threadId, question: 'Any debt?' }),
    );

    expect((done!.data as { thread_id: string }).thread_id).toBe(threadId);
    expect(
      sentMessages(provider.received[0]!)
        .slice(1)
        .map(({ role, content }) => [role, content]),
    ).toEqual([
      ['user', 'Who owns it?'],
      ['assistant', 'The founder.'],
      ['user', 'Since when?'],
      ['assistant', 'Since 2004.'],
      ['user', 'Any debt?'],
    ]);
  });

  it('shows a follow-up the earlier answers with card markers replaced by card text, unplaced cards appended, and removed documents without their note', async () => {
    const threadId = await newThread();
    await team.admin
      .from('deal_ai_question')
      .insert({
        thread_id: threadId,
        deal_id: dealId,
        asked_by: team.userId,
        question: 'Where is revenue?',
        answer: 'On page one.\n[[figure 1]]',
        status: 'answered',
        finished_at: new Date().toISOString(),
        parts: [
          {
            id: 1,
            kind: 'document',
            v: 1,
            documentId: cim,
            documentName: 'cim.pdf',
            version: 1,
            page: 1,
            note: 'The revenue table.',
          },
          {
            id: 2,
            kind: 'document',
            v: 1,
            documentId: crypto.randomUUID(),
            documentName: 'old-lease.pdf',
            version: 1,
            note: 'The lease before renewal.',
          },
        ],
      })
      .throwOnError();
    scripted(textTurn('Nothing found.'));

    await events(await post({ dealId, threadId, question: 'And margins?' }));

    expect(
      sentMessages(provider.received[0]!)
        .slice(1)
        .map(({ role, content }) => [role, content]),
    ).toEqual([
      ['user', 'Where is revenue?'],
      [
        'assistant',
        'On page one.\nDocument: cim.pdf (page 1). The revenue table.\nDocument: old-lease.pdf',
      ],
      ['user', 'And margins?'],
    ]);
  });

  it('shows a follow-up the note on an earlier card whose document lies past the first 1000 rows', async () => {
    const bigDeal = await seedDeal(team.admin, team.accountId, team.userId, {
      description: 'Delta Roofing',
    });
    const { data: folder } = await team.admin
      .from('dr_folder')
      .insert({
        account_id: team.accountId,
        deal_id: bigDeal,
        name: 'Diligence',
      })
      .select('id')
      .single()
      .throwOnError();
    const ids = Array.from({ length: 1001 }, () => crypto.randomUUID());
    for (let start = 0; start < ids.length; start += 50) {
      await Promise.all(
        ids.slice(start, start + 50).map((id, offset) =>
          appendDealEvent(team.admin, {
            dealId: bigDeal,
            aggregateType: 'dr_document',
            aggregateId: id,
            eventType: 'dr_document.added',
            payload: {
              folder_id: folder.id,
              name: `doc-${start + offset + 1}.pdf`,
              storage_path: `deal/${bigDeal}/${id}`,
              version: 1,
            },
          }),
        ),
      );
    }
    const { data: capped } = await team.user
      .from('dr_document')
      .select('id')
      .eq('deal_id', bigDeal)
      .throwOnError();
    const returnedIds = new Set(capped.map(({ id }: { id: string }) => id));
    const documentIdPastCap = ids.find((id) => !returnedIds.has(id))!;
    const { data: thread } = await team.admin
      .from('deal_ai_thread')
      .insert({ deal_id: bigDeal })
      .select('id')
      .single()
      .throwOnError();
    await team.admin
      .from('deal_ai_question')
      .insert({
        thread_id: thread.id,
        deal_id: bigDeal,
        asked_by: team.userId,
        question: 'Where is the escrow schedule?',
        answer: 'See the schedule.',
        status: 'answered',
        finished_at: new Date().toISOString(),
        parts: [
          {
            id: 1,
            kind: 'document',
            v: 1,
            documentId: documentIdPastCap,
            documentName: 'escrow.pdf',
            version: 1,
            note: 'The escrow table.',
          },
        ],
      })
      .throwOnError();
    scripted(textTurn('Nothing found.'));

    await events(
      await post({
        dealId: bigDeal,
        threadId: thread.id,
        question: 'And fees?',
      }),
    );

    expect(sentMessages(provider.received[0]!)[2]).toMatchObject({
      role: 'assistant',
      content: 'See the schedule.\nDocument: escrow.pdf. The escrow table.',
    });
  }, 120_000);

  it('shows a follow-up an earlier card on a removed document without its note', async () => {
    const removedDocumentId = crypto.randomUUID();
    const { data: folder } = await team.admin
      .from('dr_folder')
      .select('id')
      .eq('deal_id', dealId)
      .limit(1)
      .single()
      .throwOnError();
    await appendDealEvent(team.admin, {
      dealId,
      aggregateType: 'dr_document',
      aggregateId: removedDocumentId,
      eventType: 'dr_document.added',
      payload: {
        folder_id: folder.id,
        name: 'old-lease.pdf',
        storage_path: `deal/${dealId}/${removedDocumentId}`,
        version: 1,
      },
    });
    await appendDealEvent(team.admin, {
      dealId,
      aggregateType: 'dr_document',
      aggregateId: removedDocumentId,
      eventType: 'dr_document.removed',
    });
    const threadId = await newThread();
    await team.admin
      .from('deal_ai_question')
      .insert({
        thread_id: threadId,
        deal_id: dealId,
        asked_by: team.userId,
        question: 'What did the renewal change?',
        answer: 'See the old lease.',
        status: 'answered',
        finished_at: new Date().toISOString(),
        parts: [
          {
            id: 1,
            kind: 'document',
            v: 1,
            documentId: removedDocumentId,
            documentName: 'old-lease.pdf',
            version: 1,
            note: 'The lease before renewal.',
          },
        ],
      })
      .throwOnError();
    scripted(textTurn('Nothing found.'));

    await events(await post({ dealId, threadId, question: 'And the rent?' }));

    expect(sentMessages(provider.received[0]!)[2]).toMatchObject({
      role: 'assistant',
      content: 'See the old lease.\nDocument: old-lease.pdf',
    });
  });

  it("shows a follow-up an earlier card on another deal's document without its note", async () => {
    const otherDeal = await seedDeal(team.admin, team.accountId, team.userId, {
      description: 'Echo Paving',
    });
    const { data: folder } = await team.admin
      .from('dr_folder')
      .insert({
        account_id: team.accountId,
        deal_id: otherDeal,
        name: 'Diligence',
      })
      .select('id')
      .single()
      .throwOnError();
    const otherDealDocumentId = crypto.randomUUID();
    await appendDealEvent(team.admin, {
      dealId: otherDeal,
      aggregateType: 'dr_document',
      aggregateId: otherDealDocumentId,
      eventType: 'dr_document.added',
      payload: {
        folder_id: folder.id,
        name: 'elsewhere.pdf',
        storage_path: `deal/${otherDeal}/${otherDealDocumentId}`,
        version: 1,
      },
    });
    const threadId = await newThread();
    await team.admin
      .from('deal_ai_question')
      .insert({
        thread_id: threadId,
        deal_id: dealId,
        asked_by: team.userId,
        question: 'Who holds the easement?',
        answer: 'See the survey.',
        status: 'answered',
        finished_at: new Date().toISOString(),
        parts: [
          {
            id: 1,
            kind: 'document',
            v: 1,
            documentId: otherDealDocumentId,
            documentName: 'elsewhere.pdf',
            version: 1,
            note: 'The easement map.',
          },
        ],
      })
      .throwOnError();
    scripted(textTurn('Nothing found.'));

    await events(await post({ dealId, threadId, question: 'And access?' }));

    expect(sentMessages(provider.received[0]!)[2]).toMatchObject({
      role: 'assistant',
      content: 'See the survey.\nDocument: elsewhere.pdf',
    });
  });

  it('answers a follow-up whose earlier answer holds a card with a document id that is not a uuid, without that card', async () => {
    const threadId = await newThread();
    await team.admin
      .from('deal_ai_question')
      .insert({
        thread_id: threadId,
        deal_id: dealId,
        asked_by: team.userId,
        question: 'Who insures the fleet?',
        answer: 'See the policy.',
        status: 'answered',
        finished_at: new Date().toISOString(),
        parts: [
          {
            id: 1,
            kind: 'document',
            v: 1,
            documentId: 'doc-1',
            documentName: 'policy.pdf',
            version: 1,
            note: 'The policy limits.',
          },
          {
            id: 2,
            kind: 'document',
            v: 1,
            documentId: cim,
            documentName: 'cim.pdf',
            version: 1,
            note: 'The fleet list.',
          },
        ],
      })
      .throwOnError();
    scripted(textTurn('Nothing found.'));

    const [done] = await events(
      await post({ dealId, threadId, question: 'And the vans?' }),
    );

    expect(done!.event).toBe('done');
    expect(sentMessages(provider.received[0]!)[2]).toMatchObject({
      role: 'assistant',
      content: 'See the policy.\nDocument: cim.pdf. The fleet list.',
    });
  });

  it('saves a failed question with its reason as the answer', async () => {
    scripted(textTurn(''));

    const [done] = await events(await post({ dealId, question: 'Revenue?' }));

    const saved = await savedQuestion((done!.data as { id: string }).id);
    expect(saved).toMatchObject({
      status: 'failed',
      answer: 'The AI returned no answer',
    });
    expect(done!.data).toMatchObject({
      status: 'failed',
      answer: 'The AI returned no answer',
    });
  });

  it('saves a question whose credits ran out without an answer', async () => {
    await team.admin
      .from('outreach_setting')
      .update({ ai_monthly_credit_cap: 0 })
      .eq('account_id', team.accountId)
      .throwOnError();
    scripted(textTurn('Too late.'));

    const [done] = await events(await post({ dealId, question: 'Revenue?' }));

    const saved = await savedQuestion((done!.data as { id: string }).id);
    expect(saved).toMatchObject({ status: 'credits_ran_out', answer: null });
    expect(saved.finished_at).not.toBeNull();
  });

  it('still saves the outcome after the asker closes the stream', async () => {
    scripted(
      toolTurn('search_documents', { query: 'EBITDA' }),
      textTurn('Revenue was 1.4 million [cim.pdf v1, p. 1].'),
    );

    const threadId = await newThread();

    const response = await post({
      dealId,
      threadId,
      question: 'What was revenue?',
    });
    await response.body!.cancel();

    await vi.waitFor(
      async () => {
        const { data } = await team.admin
          .from('deal_ai_question')
          .select('status, answer')
          .eq('thread_id', threadId)
          .single()
          .throwOnError();
        expect(data).toEqual({
          status: 'answered',
          answer: 'Revenue was 1.4 million [cim.pdf v1, p. 1].',
        });
      },
      { timeout: 10_000 },
    );
  });

  it('refuses a second question while one is running', async () => {
    const threadId = await newThread();
    await team.user
      .from('deal_ai_question')
      .insert({ thread_id: threadId, deal_id: dealId, question: 'First?' })
      .throwOnError();

    const response = await post({ dealId, threadId, question: 'Second?' });

    await team.admin
      .from('deal_ai_question')
      .update({ status: 'failed', finished_at: new Date().toISOString() })
      .eq('thread_id', threadId)
      .throwOnError();
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: 'A question is already running',
      code: 'already_running',
    });
    expect(provider.received).toEqual([]);
  });

  it('leaves no empty thread when the first question of a new thread is refused', async () => {
    const threadId = await newThread();
    await team.user
      .from('deal_ai_question')
      .insert({ thread_id: threadId, deal_id: dealId, question: 'First?' })
      .throwOnError();
    const threadsBefore = await threadsIn(dealId);

    const response = await post({ dealId, question: 'Second?' });

    const threadsAfter = await threadsIn(dealId);
    await team.admin
      .from('deal_ai_question')
      .update({ status: 'failed', finished_at: new Date().toISOString() })
      .eq('thread_id', threadId)
      .throwOnError();
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: 'A question is already running',
      code: 'already_running',
    });
    expect(threadsAfter).toEqual(threadsBefore);
  });

  it('refuses a question in a full thread', async () => {
    const threadId = await newThread();
    for (let index = 0; index < 20; index += 1) {
      await finishedQuestion(threadId, `Question ${index}?`, 'Answer.');
    }

    const response = await post({ dealId, threadId, question: 'One more?' });

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: 'This thread is full; start a new one',
      code: 'thread_full',
    });
    expect(provider.received).toEqual([]);
  });

  it('refuses a team with no AI provider before saving a question', async () => {
    world.client = unconnected.user;
    const otherDeal = await seedDeal(
      unconnected.admin,
      unconnected.accountId,
      unconnected.userId,
      { description: 'Beta Roofing' },
    );

    const response = await post({ dealId: otherDeal, question: 'Revenue?' });

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: 'Connect an AI provider first',
      code: 'connect_ai_provider',
    });
    const { data } = await unconnected.admin
      .from('deal_ai_question')
      .select('id')
      .eq('deal_id', otherDeal)
      .throwOnError();
    expect(data).toEqual([]);
  });

  it("refuses a deal the asker can't see as not found", async () => {
    world.client = unconnected.user;

    const response = await post({ dealId, question: 'Revenue?' });

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: 'Deal not found',
      code: 'deal_not_found',
    });
    expect(provider.received).toEqual([]);
  });

  it('refuses a signed-out request', async () => {
    world.client = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      { auth: { persistSession: false, autoRefreshToken: false } },
    );

    const response = await post({ dealId, question: 'Revenue?' });

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      error: 'Authentication required',
      code: 'unauthenticated',
    });
  });

  it('refuses a locked team before saving a question', async () => {
    await team.admin
      .from('accounts')
      .update({
        trial_ends_at: new Date(Date.now() - 86_400_000).toISOString(),
      })
      .eq('id', team.accountId)
      .throwOnError();

    const response = await post({ dealId, question: 'Revenue?' });

    await team.admin
      .from('accounts')
      .update({
        trial_ends_at: new Date(Date.now() + 86_400_000).toISOString(),
      })
      .eq('id', team.accountId)
      .throwOnError();
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: 'team_read_only' });
    expect(provider.received).toEqual([]);
  });

  it('saves model output that holds NUL characters without them', async () => {
    scripted(
      toolTurn('no_such_tool', {
        'k\u0000ey': 'nul \u0000 byte',
        text: 'a\\u0000b',
      }),
      textTurn('Nothing\u0000 found.'),
    );

    const [progress, done, ...rest] = await events(
      await post({ dealId, question: 'Revenue?' }),
    );

    expect(progress).toEqual({ event: 'progress', data: { kind: 'working' } });
    expect(done!.event).toBe('done');
    expect(rest).toEqual([]);
    const saved = await savedQuestion((done!.data as { id: string }).id);
    expect(saved).toMatchObject({
      status: 'answered',
      answer: 'Nothing found.',
      steps: [
        {
          tool: 'no_such_tool',
          input: { key: 'nul  byte', text: 'a\\u0000b' },
          isError: true,
        },
      ],
    });
  });

  it('ends the stream with a generic error and marks the question failed when the run crashes', async () => {
    const threadId = await newThread();
    scripted(textTurn('Revenue was 1.4 million.'));
    world.adminCrashes = true;

    const received = await events(
      await post({ dealId, threadId, question: 'Revenue?' }),
    );

    expect(received).toEqual([
      {
        event: 'error',
        data: { error: 'Something went wrong', code: 'stream_failed' },
      },
    ]);
    const { data: question } = await team.admin
      .from('deal_ai_question')
      .select('status, answer, finished_at')
      .eq('thread_id', threadId)
      .single()
      .throwOnError();
    expect(question).toEqual({
      status: 'failed',
      answer: 'The question could not be answered',
      finished_at: expect.any(String),
    });
  });

  it('ends the stream with a generic error and marks the question failed when a read after the start crashes', async () => {
    const threadId = await newThread();
    let started = false;
    world.client = Object.assign(Object.create(team.user), {
      rpc: (name: string, args: unknown) => {
        started ||= name === 'start_deal_ai_question';
        return team.user.rpc(name, args as Record<string, unknown>);
      },
      from: (table: string) => {
        if (started) {
          throw new Error('The database is down');
        }
        return team.user.from(table);
      },
    });

    const received = await events(
      await post({ dealId, threadId, question: 'Revenue?' }),
    );

    expect(received).toEqual([
      {
        event: 'error',
        data: { error: 'Something went wrong', code: 'stream_failed' },
      },
    ]);
    const { data: question } = await team.admin
      .from('deal_ai_question')
      .select('status, answer, finished_at')
      .eq('thread_id', threadId)
      .single()
      .throwOnError();
    expect(question).toEqual({
      status: 'failed',
      answer: 'The question could not be answered',
      finished_at: expect.any(String),
    });
    expect(provider.received).toEqual([]);
  });

  it('marks the question failed, and says it was not saved, when the save is refused', async () => {
    const threadId = await newThread();
    scripted(textTurn('Revenue was 1.4 million.'));
    world.saveRefused = true;

    const received = await events(
      await post({ dealId, threadId, question: 'Revenue?' }),
    );

    expect(received).toEqual([
      {
        event: 'error',
        data: { error: 'The answer could not be saved', code: 'save_failed' },
      },
    ]);
    const { data: question } = await team.admin
      .from('deal_ai_question')
      .select('status, answer, finished_at')
      .eq('thread_id', threadId)
      .single()
      .throwOnError();
    expect(question).toEqual({
      status: 'failed',
      answer: 'The question could not be answered',
      finished_at: expect.any(String),
    });
  });

  const notSaved = {
    event: 'error',
    data: { error: 'The answer could not be saved', code: 'save_failed' },
  };
  const crashed = {
    event: 'error',
    data: { error: 'Something went wrong', code: 'stream_failed' },
  };

  it.each([
    [
      'answers',
      () => scripted(textTurn('Revenue was 1.4 million.')),
      async () => {},
      notSaved,
    ],
    ['finds no answer', () => scripted(textTurn('')), async () => {}, notSaved],
    [
      'runs out of credits',
      () =>
        scripted(
          toolTurn('list_documents', {}),
          textTurn('Revenue was 1.4 million.'),
        ),
      async () => {
        await team.admin
          .from('outreach_setting')
          .update({ ai_monthly_credit_cap: 0 })
          .eq('account_id', team.accountId)
          .throwOnError();
      },
      notSaved,
    ],
    [
      'crashes',
      () => scripted(textTurn('Revenue was 1.4 million.')),
      async () => {
        world.adminCrashes = true;
      },
      crashed,
    ],
  ])(
    'does not change a question already swept as failed when its run then %s',
    async (_case, arrange, onceSwept, heard) => {
      const threadId = await newThread();
      arrange();
      provider.reply.delayMs = 2000;

      const response = await post({ dealId, threadId, question: 'Revenue?' });
      await vi.waitFor(() => expect(provider.received).toHaveLength(1));
      provider.reply.delayMs = 0;
      const { data: swept } = await team.admin
        .from('deal_ai_question')
        .update({ status: 'failed', finished_at: new Date().toISOString() })
        .eq('thread_id', threadId)
        .select('*')
        .single()
        .throwOnError();
      await onceSwept();
      const received = await events(response);

      expect(received.filter(({ event }) => event !== 'progress')).toEqual([
        heard,
      ]);
      expect(await savedQuestion(swept.id)).toEqual(swept);
    },
  );

  it('ends the stream with an error when the question was deleted before its outcome was saved', async () => {
    const threadId = await newThread();
    scripted(textTurn('Nothing found.'));
    provider.reply.delayMs = 2000;

    const response = await post({ dealId, threadId, question: 'Revenue?' });
    await vi.waitFor(() => expect(provider.received).toHaveLength(1));
    await team.admin
      .from('deal_ai_question')
      .update({ created_at: new Date(Date.now() - 11 * 60_000).toISOString() })
      .eq('thread_id', threadId)
      .throwOnError();
    await team.user
      .from('deal_ai_question')
      .delete()
      .eq('thread_id', threadId)
      .throwOnError();
    const received = await events(response);
    provider.reply.delayMs = 0;

    expect(received).toEqual([
      {
        event: 'error',
        data: { error: 'The answer could not be saved', code: 'save_failed' },
      },
    ]);
  });

  it('accepts a question of 4,000 characters', async () => {
    scripted(textTurn('Nothing found.'));

    const [done] = await events(
      await post({ dealId, question: 'q'.repeat(4000) }),
    );

    expect(done!.event).toBe('done');
  });

  it.each([
    [
      'a question that is not a string',
      { question: 5 },
      'dealId and question are required',
      'invalid_request',
    ],
    ['an empty question', { question: '' }, 'Ask a question', 'empty_question'],
    [
      'a blank question',
      { question: '  \n\t ' },
      'Ask a question',
      'empty_question',
    ],
    [
      'a 4,001 character question',
      { question: 'q'.repeat(4001) },
      'A question can be at most 4,000 characters',
      'question_too_long',
    ],
    [
      'an unknown locale',
      { question: 'Revenue?', locale: 'fr' },
      'Unknown locale',
      'unknown_locale',
    ],
    [
      'a missing locale',
      { question: 'Revenue?', locale: undefined },
      'Unknown locale',
      'unknown_locale',
    ],
    [
      'a thread id that is not a string',
      { question: 'Revenue?', threadId: 7 },
      'threadId must be a string',
      'invalid_request',
    ],
  ])(
    'refuses %s before writing anything',
    async (_case, fields, error, code) => {
      const before = await questionsIn(dealId);

      const response = await post({ dealId, ...fields });

      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error, code });
      expect(await questionsIn(dealId)).toEqual(before);
      expect(provider.received).toEqual([]);
    },
  );

  it.each([
    ['is not a uuid', async () => 'thread-1'],
    [
      'belongs to another deal',
      async () => {
        const otherDeal = await seedDeal(
          team.admin,
          team.accountId,
          team.userId,
          { description: 'Gamma Electric' },
        );
        const { data } = await team.admin
          .from('deal_ai_thread')
          .insert({ deal_id: otherDeal })
          .select('id')
          .single()
          .throwOnError();
        return data.id as string;
      },
    ],
  ])('refuses a thread that %s as not found', async (_case, thread) => {
    const before = await questionsIn(dealId);

    const response = await post({
      dealId,
      threadId: await thread(),
      question: 'Revenue?',
    });

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: 'Thread not found',
      code: 'thread_not_found',
    });
    expect(await questionsIn(dealId)).toEqual(before);
    expect(provider.received).toEqual([]);
  });
});
