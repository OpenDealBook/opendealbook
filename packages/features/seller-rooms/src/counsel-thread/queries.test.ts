import { afterEach, expect, it, vi } from 'vitest';

import { getSupabaseServerAdminClient } from '@odb/supabase/admin';

import { sellerCounselThreadFileUrl } from './queries';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('gives the browser a thread file link at the public Supabase URL', async () => {
  vi.stubEnv('SUPABASE_URL', 'http://gateway.internal:8000');
  vi.stubEnv('SUPABASE_PUBLIC_URL', 'https://app.example/supabase');
  vi.stubEnv('SUPABASE_ANON_KEY', 'anon-key');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-role-key');
  vi.stubGlobal('fetch', async (input: string) =>
    input.includes('/rest/v1/')
      ? Response.json([{ name: 'Draft 1.docx', storage_path: 'deal-1/f' }])
      : Response.json({
          signedURL: '/object/sign/thread/deal-1/f?token=t.1',
        }),
  );

  expect(
    await sellerCounselThreadFileUrl(getSupabaseServerAdminClient(), 'file-1'),
  ).toBe(
    'https://app.example/supabase/storage/v1/object/sign/thread/deal-1/f?token=t.1&download=Draft%201.docx',
  );
});
