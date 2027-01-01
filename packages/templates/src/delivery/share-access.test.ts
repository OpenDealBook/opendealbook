import { afterEach, expect, it, vi } from 'vitest';

import { getSupabaseServerAdminClient } from '@odb/supabase/admin';

import { respondToSellerShareRequest } from './share-access';

const ROOM = 'a0000000-0000-4000-8000-000000000001';
const SHARE = '0b6c1f2e-8a43-4c1d-9a7e-2f5d3c4b1a90';

const answers: Record<string, unknown> = {
  '/auth/v1/token': {
    access_token: 'seller-token',
    refresh_token: 'refresh-token',
    expires_in: 3600,
    user: { id: 'seller-1' },
  },
  '/auth/v1/user': { id: 'seller-1' },
  '/rest/v1/rpc/is_seller_room_member': true,
  '/rest/v1/document_share': [
    {
      room_id: ROOM,
      account_id: 'account-1',
      recipient_user_id: 'seller-1',
      first_viewed_at: '2026-01-01T00:00:00Z',
      generated_document: { pdf_path: 'a/d/doc.pdf' },
    },
  ],
  '/storage/v1/object/sign/generated/a/d/doc.pdf': {
    signedURL: '/object/sign/generated/a/d/doc.pdf?token=t.1',
  },
  '/rest/v1/seller_room_activity': null,
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('redirects a room member to the PDF at the public Supabase URL', async () => {
  vi.stubEnv('SUPABASE_URL', 'http://gateway.internal:8000');
  vi.stubEnv('SUPABASE_PUBLIC_URL', 'https://app.example/supabase');
  vi.stubEnv('SUPABASE_ANON_KEY', 'anon-key');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-role-key');
  vi.stubGlobal('fetch', async (input: string) =>
    Response.json(answers[new URL(input).pathname]),
  );
  const admin = getSupabaseServerAdminClient();
  await admin.auth.signInWithPassword({
    email: 'seller@example.com',
    password: 'password',
  });

  const response = await respondToSellerShareRequest({
    client: admin,
    admin,
    request: new Request(
      `https://app.example/seller/rooms/${ROOM}/documents/${SHARE}`,
    ),
    roomId: ROOM,
    shareId: SHARE,
  });

  expect([response.status, response.headers.get('location')]).toEqual([
    307,
    'https://app.example/supabase/storage/v1/object/sign/generated/a/d/doc.pdf?token=t.1',
  ]);
});
