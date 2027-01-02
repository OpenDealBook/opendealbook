import { beforeEach, expect, it, vi } from 'vitest';
import type { ZodType } from 'zod';

const database = vi.hoisted(() => ({
  events: [] as Array<{ p_event_type: string; p_payload: unknown }>,
}));

vi.mock('@odb/next/actions', () => ({
  enhanceAction:
    (fn: (data: unknown) => unknown, { schema }: { schema: ZodType }) =>
    (input: unknown) =>
      fn(schema.parse(input)),
}));

vi.mock('@odb/supabase/server', () => ({
  getSupabaseServerClient: () => ({
    rpc: async (_name: string, event: (typeof database.events)[number]) => {
      database.events.push(event);
      return { error: null };
    },
  }),
}));

import { scheduleMeeting } from './meeting-actions';

beforeEach(() => {
  database.events = [];
});

function scheduleWithNotes(notes: string) {
  return scheduleMeeting({
    account_id: '11111111-1111-4111-8111-111111111111',
    deal_id: '22222222-2222-4222-8222-222222222222',
    type: 'site_visit',
    notes,
  });
}

function scheduledWithNotes(notes: string | null) {
  return expect.objectContaining({
    p_event_type: 'meeting.scheduled',
    p_payload: expect.objectContaining({ notes }),
  });
}

it('keeps the notes typed while scheduling on the scheduled meeting', async () => {
  await scheduleWithNotes('Ask about the roof lease');

  expect(database.events).toContainEqual(
    scheduledWithNotes('Ask about the roof lease'),
  );
});

it('schedules without notes when only spaces and blank lines were typed', async () => {
  await scheduleWithNotes('  \n \n');

  expect(database.events).toContainEqual(scheduledWithNotes(null));
});

it('trims blanks around the notes typed while scheduling', async () => {
  await scheduleWithNotes('  Ask about the roof lease \n');

  expect(database.events).toContainEqual(
    scheduledWithNotes('Ask about the roof lease'),
  );
});
