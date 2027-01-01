import { beforeEach, describe, expect, it, vi } from 'vitest';

const appendSpy = vi.fn();
const createSignedUploadUrl = vi.fn();
const generateStructured = vi.fn();

const removeObjects = vi.fn();

const storageFrom = vi.fn(() => ({
  createSignedUploadUrl,
  remove: removeObjects,
}));

const stored = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[] }));

const access = vi.hoisted(() => ({
  dealAccount: null as string | null,
  mayWork: false,
}));

vi.mock('@odb/next/actions', () => ({
  enhanceAction: (fn: unknown) => fn,
}));

vi.mock('@odb/supabase/server', () => ({
  getSupabaseServerClient: () => ({
    storage: { from: storageFrom },
    from: (table: string) => ({
      select: (column: string) => {
        const matching = (rows: Record<string, unknown>[]) => ({
          eq: (filter: string, value: unknown) =>
            matching(rows.filter((row) => row[filter] === value)),
          maybeSingle: () => ({
            throwOnError: async () => ({
              data: access.dealAccount && { account_id: access.dealAccount },
            }),
          }),
          single: () => ({
            throwOnError: async () => {
              const [row] = rows;
              if (!row) throw new Error('no rows returned');
              return { data: { [column]: row[column] } };
            },
          }),
        });
        return matching(stored.rows.filter((row) => row.table === table));
      },
    }),
    rpc: () => ({ throwOnError: async () => ({ data: access.mayWork }) }),
  }),
}));

vi.mock('@odb/events', () => ({
  appendDealEvent: (_client: unknown, input: unknown) => {
    appendSpy(input);
    return Promise.resolve([{ deal_seq: 1, aggregate_seq: 1 }]);
  },
}));

vi.mock('@odb/ai/server', () => ({
  generateStructured: (input: unknown) => generateStructured(input),
}));

import {
  attachMeetingRecording,
  createMeetingRecordingUploadUrl,
  summarizeMeeting,
} from './meeting-recording';

type Action = (
  data: Record<string, unknown>,
  user: { id: string },
) => Promise<unknown>;

const runUploadUrl = createMeetingRecordingUploadUrl as unknown as Action;
const runAttach = attachMeetingRecording as unknown as Action;
const runSummarize = summarizeMeeting as unknown as Action;

const DEAL = '00000000-0000-4000-8000-000000000002';
const OTHER_DEAL = '00000000-0000-4000-8000-000000000005';
const MEETING = '00000000-0000-4000-8000-000000000003';
const OTHER_MEETING = '00000000-0000-4000-8000-000000000004';
const OTHER_DEAL_MEETING = '00000000-0000-4000-8000-000000000006';
const ACCOUNT = '00000000-0000-4000-8000-000000000001';
const user = { id: 'user-1' };

const recordingPathEndingIn = (name: string) =>
  expect.stringMatching(
    new RegExp(`^deal/${DEAL}/${MEETING}/[^/]+-${RegExp.escape(name)}$`),
  );

const storeRecordingPath = (recordingPath: string | null) => {
  stored.rows = [
    {
      table: 'meeting',
      id: OTHER_MEETING,
      deal_id: DEAL,
      recording_path: `deal/${DEAL}/${OTHER_MEETING}/other.mp4`,
    },
    {
      table: 'meeting',
      id: MEETING,
      deal_id: DEAL,
      recording_path: recordingPath,
    },
    {
      table: 'meeting',
      id: OTHER_DEAL_MEETING,
      deal_id: OTHER_DEAL,
      recording_path: `deal/${OTHER_DEAL}/${OTHER_DEAL_MEETING}/theirs.mp4`,
    },
  ];
};

beforeEach(() => {
  vi.clearAllMocks();
  access.dealAccount = ACCOUNT;
  access.mayWork = true;
  storeRecordingPath(null);
});

describe('createMeetingRecordingUploadUrl', () => {
  it('signs an upload under the deal-scoped recording path', async () => {
    createSignedUploadUrl.mockResolvedValue({
      data: {
        signedUrl:
          'http://gateway.internal:8000/storage/v1/object/upload/sign/p?token=tok',
        token: 'tok',
        path: 'p',
      },
      error: null,
    });

    const result = await runUploadUrl(
      { deal_id: DEAL, meeting_id: MEETING, filename: 'call.mp4' },
      user,
    );

    expect(storageFrom).toHaveBeenCalledWith('meeting-recordings');
    expect(result).toEqual({
      path: recordingPathEndingIn('call.mp4'),
      token: 'tok',
    });
    expect(createSignedUploadUrl).toHaveBeenCalledWith(
      (result as { path: string }).path,
    );
  });

  it('signs and returns a key whose filename holds no encoded or literal separators', async () => {
    createSignedUploadUrl.mockResolvedValue({
      data: { token: 'tok' },
      error: null,
    });

    const result = await runUploadUrl(
      {
        deal_id: DEAL,
        meeting_id: MEETING,
        filename: 'calls%2Fq3 review\\final.mp4',
      },
      user,
    );

    expect(result).toEqual({
      path: recordingPathEndingIn('calls_2Fq3_review_final.mp4'),
      token: 'tok',
    });
    expect(createSignedUploadUrl).toHaveBeenCalledWith(
      (result as { path: string }).path,
    );
  });

  it('gives names that sanitise identically different keys in the same meeting', async () => {
    createSignedUploadUrl.mockResolvedValue({
      data: { token: 'tok' },
      error: null,
    });

    const upload = (filename: string) =>
      runUploadUrl(
        { deal_id: DEAL, meeting_id: MEETING, filename },
        user,
      ) as Promise<{ path: string }>;

    const spaced = await upload('call 1.mp4');
    const underscored = await upload('call_1.mp4');

    expect(spaced.path).not.toBe(underscored.path);
    expect(spaced.path).toEqual(recordingPathEndingIn('call_1.mp4'));
    expect(underscored.path).toEqual(recordingPathEndingIn('call_1.mp4'));
  });
});

describe('attachMeetingRecording', () => {
  it('records the recording and transcript paths on the meeting via meeting.updated', async () => {
    await runAttach(
      {
        id: MEETING,
        deal_id: DEAL,
        recording_path: `deal/${DEAL}/${MEETING}/call.mp4`,
        transcript_text: 'hello world',
      },
      user,
    );

    const append = appendSpy.mock.calls.at(-1)?.[0] as {
      eventType: string;
      aggregateType: string;
      aggregateId: string;
      dealId: string;
      payload: Record<string, unknown>;
    };

    expect(append.eventType).toBe('meeting.updated');
    expect(append.aggregateType).toBe('meeting');
    expect(append.aggregateId).toBe(MEETING);
    expect(append.dealId).toBe(DEAL);
    expect(append.payload).toMatchObject({
      recording_path: `deal/${DEAL}/${MEETING}/call.mp4`,
      transcript_text: 'hello world',
    });
  });

  it('logs the replaced and the new path once and keeps the replaced file', async () => {
    storeRecordingPath(`deal/${DEAL}/${MEETING}/first.mp4`);

    await runAttach(
      {
        id: MEETING,
        deal_id: DEAL,
        recording_path: `deal/${DEAL}/${MEETING}/second.mp4`,
      },
      user,
    );

    expect(appendSpy.mock.calls).toEqual([
      [
        expect.objectContaining({
          aggregateId: MEETING,
          payload: expect.objectContaining({
            recording_path: `deal/${DEAL}/${MEETING}/second.mp4`,
            replaced_recording_path: `deal/${DEAL}/${MEETING}/first.mp4`,
          }),
        }),
      ],
    ]);
    expect(removeObjects).not.toHaveBeenCalled();
  });

  it('refuses a meeting from another deal without logging anything', async () => {
    const attach = runAttach(
      {
        id: OTHER_DEAL_MEETING,
        deal_id: DEAL,
        recording_path: `deal/${DEAL}/${OTHER_DEAL_MEETING}/call.mp4`,
      },
      user,
    );

    await expect(attach).rejects.toThrow('no rows returned');
    expect(appendSpy).not.toHaveBeenCalled();
  });

  it.each([
    [
      'the first recording',
      null,
      { recording_path: `deal/${DEAL}/${MEETING}/first.mp4` },
    ],
    [
      'only a transcript',
      `deal/${DEAL}/${MEETING}/first.mp4`,
      { transcript_text: 'hello world' },
    ],
  ])(
    'logs no replacement when attaching %s',
    async (_case, before, attached) => {
      storeRecordingPath(before);

      await runAttach({ id: MEETING, deal_id: DEAL, ...attached }, user);

      expect(appendSpy).toHaveBeenCalledOnce();
      expect(appendSpy.mock.calls[0]?.[0].payload).not.toHaveProperty(
        'replaced_recording_path',
      );
    },
  );
});

describe('summarizeMeeting', () => {
  it('generates a summary from the transcript and stores it via meeting.updated', async () => {
    generateStructured.mockResolvedValue({
      ok: true,
      value: { summary: 'Three decisions made.' },
    });

    const result = await runSummarize(
      {
        id: MEETING,
        deal_id: DEAL,
        transcript_text: 'long transcript',
      },
      user,
    );

    expect(generateStructured).toHaveBeenCalledWith(
      expect.objectContaining({ scope: { accountId: ACCOUNT, dealId: DEAL } }),
    );

    const append = appendSpy.mock.calls.at(-1)?.[0] as {
      eventType: string;
      aggregateId: string;
      payload: Record<string, unknown>;
    };

    expect(append.eventType).toBe('meeting.updated');
    expect(append.aggregateId).toBe(MEETING);
    expect(append.payload).toMatchObject({ summary: 'Three decisions made.' });
    expect(result).toEqual({ ok: true, summary: 'Three decisions made.' });
  });

  it('keeps the meeting without a summary and says why when AI is skipped', async () => {
    generateStructured.mockResolvedValue({
      ok: false,
      reason: 'Connect an AI provider first',
    });
    appendSpy.mockClear();

    const result = await runSummarize(
      { id: MEETING, deal_id: DEAL, transcript_text: 'long transcript' },
      user,
    );

    expect(result).toEqual({
      ok: false,
      reason: 'Connect an AI provider first',
    });
    expect(appendSpy).not.toHaveBeenCalled();
  });

  it.each([
    ["can't see the deal", () => (access.dealAccount = null)],
    ["can't work the deal", () => (access.mayWork = false)],
  ])('refuses a caller who %s, without calling the AI', async (_case, deny) => {
    deny();

    const result = await runSummarize(
      { id: MEETING, deal_id: DEAL, transcript_text: 'long transcript' },
      user,
    );

    expect(result).toEqual({
      ok: false,
      reason: 'Only the deal team can summarize this meeting.',
    });
    expect(generateStructured).not.toHaveBeenCalled();
    expect(appendSpy).not.toHaveBeenCalled();
  });
});
