import { afterEach, expect, it, vi } from 'vitest';

import { getSupabaseServerAdminClient } from './admin';
import { browserStorageUrl } from './index';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('addresses a signed link at the public Supabase URL and keeps its path and token', async () => {
  vi.stubEnv('SUPABASE_URL', 'http://gateway.internal:8000');
  vi.stubEnv('SUPABASE_PUBLIC_URL', 'https://app.example/supabase');
  vi.stubEnv('SUPABASE_ANON_KEY', 'anon-key');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-role-key');
  vi.stubGlobal('fetch', async () =>
    Response.json({ signedURL: '/object/sign/generated/a.pdf?token=t.1' }),
  );
  const { data } = await getSupabaseServerAdminClient()
    .storage.from('generated')
    .createSignedUrl('a.pdf', 60, { download: true });

  expect(browserStorageUrl(data!.signedUrl)).toBe(
    'https://app.example/supabase/storage/v1/object/sign/generated/a.pdf?token=t.1&download=',
  );
});

it('refuses to produce a link when the public Supabase URL is unset', () => {
  vi.stubEnv('SUPABASE_PUBLIC_URL', undefined);

  expect(() =>
    browserStorageUrl(
      'http://gateway.internal:8000/storage/v1/object/sign/generated/a.pdf?token=t.1',
    ),
  ).toThrow('SUPABASE_PUBLIC_URL');
});

it('joins the storage path with one slash when the public Supabase URL ends in slashes', () => {
  vi.stubEnv('SUPABASE_PUBLIC_URL', 'https://app.example/supabase//');

  expect(
    browserStorageUrl(
      'http://gateway.internal:8000/storage/v1/object/sign/generated/a.pdf?token=t.1',
    ),
  ).toBe(
    'https://app.example/supabase/storage/v1/object/sign/generated/a.pdf?token=t.1',
  );
});
