import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { getSupabaseServerAdminClient } from '@odb/supabase/admin';

import { signedDocumentUrl } from './signed-document-url';

const document = {
  name: 'Lease 1.pdf',
  deal_id: 'deal-1',
  storage_path: 'deal/deal-1/lease.pdf',
};

beforeEach(() => {
  vi.stubEnv('SUPABASE_URL', 'http://gateway.internal:8000');
  vi.stubEnv('SUPABASE_PUBLIC_URL', 'https://app.example/supabase');
  vi.stubEnv('SUPABASE_ANON_KEY', 'anon-key');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-role-key');
  vi.stubGlobal('fetch', async () =>
    Response.json({
      signedURL: '/object/sign/data-room/deal/deal-1/lease.pdf?token=t.1',
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it.each([
  ['preview', ''],
  ['download', 'Lease%201.pdf'],
] as const)(
  'gives the browser a %s link at the public Supabase URL',
  async (disposition, downloadName) => {
    expect(
      await signedDocumentUrl(
        getSupabaseServerAdminClient(),
        document,
        disposition,
      ),
    ).toBe(
      `https://app.example/supabase/storage/v1/object/sign/data-room/deal/deal-1/lease.pdf?token=t.1&download=${downloadName}`,
    );
  },
);
