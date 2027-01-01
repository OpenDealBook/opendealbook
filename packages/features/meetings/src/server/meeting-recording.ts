'use server';

import { dealAiScope } from '@odb/ai/scope';
import { generateStructured } from '@odb/ai/server';
import { appendDealEvent } from '@odb/events';
import { enhanceAction } from '@odb/next/actions';
import { getSupabaseServerClient } from '@odb/supabase/server';
import { storageKeyName } from '@odb/supabase/storage-key';

import {
  attachMeetingRecordingSchema,
  meetingRecordingUploadUrlSchema,
  summarizeMeetingSchema,
} from '../schema/meeting.schema';

const BUCKET = 'meeting-recordings';

const SUMMARY_SYSTEM =
  'You summarize an M&A deal meeting transcript into a concise recap of ' +
  'decisions, open questions, and next steps. Reply as JSON {"summary": string}.';

export const createMeetingRecordingUploadUrl = enhanceAction(
  async (data) => {
    const path = `deal/${data.deal_id}/${data.meeting_id}/${crypto.randomUUID()}-${storageKeyName(data.filename)}`;

    const { data: signed, error } = await getSupabaseServerClient()
      .storage.from(BUCKET)
      .createSignedUploadUrl(path);

    if (error) {
      throw error;
    }

    return { path, token: signed.token };
  },
  { auth: true, schema: meetingRecordingUploadUrlSchema },
);

async function fetchRecordingPath(
  client: ReturnType<typeof getSupabaseServerClient>,
  meetingId: string,
  dealId: string,
) {
  const { data: meeting } = await client
    .from('meeting')
    .select('recording_path')
    .eq('id', meetingId)
    .eq('deal_id', dealId)
    .single()
    .throwOnError();

  return meeting.recording_path;
}

export const attachMeetingRecording = enhanceAction(
  async (data) => {
    const client = getSupabaseServerClient();

    const replacedPath =
      data.recording_path &&
      (await fetchRecordingPath(client, data.id, data.deal_id));

    await appendDealEvent(client, {
      dealId: data.deal_id,
      aggregateType: 'meeting',
      aggregateId: data.id,
      eventType: 'meeting.updated',
      payload: {
        recording_path: data.recording_path ?? null,
        ...(replacedPath && { replaced_recording_path: replacedPath }),
        transcript_path: data.transcript_path ?? null,
        transcript_text: data.transcript_text ?? null,
      },
    });

    return data.id;
  },
  { auth: true, schema: attachMeetingRecordingSchema },
);

export const summarizeMeeting = enhanceAction(
  async (data) => {
    const client = getSupabaseServerClient();
    const scope = await dealAiScope(client, data.deal_id, 'deals.work');

    if (typeof scope === 'string') {
      return {
        ok: false as const,
        reason: 'Only the deal team can summarize this meeting.',
      };
    }

    const generated = await generateStructured<{ summary: string }>({
      scope,
      system: SUMMARY_SYSTEM,
      prompt: data.transcript_text,
      parse: (raw) => ({
        summary: String((raw as { summary: string }).summary),
      }),
    });

    if (!generated.ok) {
      return generated;
    }

    const { summary } = generated.value;

    await appendDealEvent(client, {
      dealId: data.deal_id,
      aggregateType: 'meeting',
      aggregateId: data.id,
      eventType: 'meeting.updated',
      payload: { summary },
    });

    return { ok: true as const, summary };
  },
  { auth: true, schema: summarizeMeetingSchema },
);
