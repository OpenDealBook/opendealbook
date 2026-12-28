import { afterEach, expect, it, vi } from 'vitest';

import { brandLogoUrl } from './logo-url';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('gives the browser a logo link at the public Supabase URL', async () => {
  vi.stubEnv('SUPABASE_URL', 'http://gateway.internal:8000');
  vi.stubEnv('SUPABASE_PUBLIC_URL', 'https://app.example/supabase');
  vi.stubEnv('SUPABASE_ANON_KEY', 'anon-key');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-role-key');
  vi.stubGlobal('fetch', async () =>
    Response.json({
      signedURL: '/object/sign/brand/bank.test/logo?token=t.1',
    }),
  );

  expect(await brandLogoUrl('bank.test/logo')).toBe(
    'https://app.example/supabase/storage/v1/object/sign/brand/bank.test/logo?token=t.1',
  );
});
