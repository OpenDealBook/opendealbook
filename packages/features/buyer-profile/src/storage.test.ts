import { afterEach, expect, it, vi } from 'vitest';

import { getSupabaseServerAdminClient } from '@odb/supabase/admin';

import { buyerProfilePhotoSignedUrl, uploadBuyerProfilePhoto } from './storage';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('stores a photo whose name storage keys cannot hold', async () => {
  const uploads: string[] = [];
  const client = {
    storage: {
      from: () => ({
        upload: async (path: string) => {
          uploads.push(path);
          return { data: { path }, error: null };
        },
      }),
    },
  } as unknown as Parameters<typeof uploadBuyerProfilePhoto>[0];

  await uploadBuyerProfilePhoto(
    client,
    'acc-1',
    new File(['x'], '[Me] & family.png', { type: 'image/png' }),
  );

  expect(uploads[0]).toMatch(/^acc-1\/[0-9a-f-]+-[A-Za-z0-9._-]+$/);
});

it('gives the browser a photo link at the public Supabase URL', async () => {
  vi.stubEnv('SUPABASE_URL', 'http://gateway.internal:8000');
  vi.stubEnv('SUPABASE_PUBLIC_URL', 'https://app.example/supabase');
  vi.stubEnv('SUPABASE_ANON_KEY', 'anon-key');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-role-key');
  vi.stubGlobal('fetch', async () =>
    Response.json({
      signedURL: '/object/sign/buyer-profile/acc-1/me.png?token=t.1',
    }),
  );

  expect(
    await buyerProfilePhotoSignedUrl(
      getSupabaseServerAdminClient(),
      'acc-1/me.png',
    ),
  ).toBe(
    'https://app.example/supabase/storage/v1/object/sign/buyer-profile/acc-1/me.png?token=t.1',
  );
});
