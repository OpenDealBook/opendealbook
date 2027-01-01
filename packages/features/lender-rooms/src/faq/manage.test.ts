import { createClient } from '@supabase/supabase-js';

import { expect, it, vi } from 'vitest';

const GATEWAY = 'http://gateway.internal:8000';
const DEAL = '00000000-0000-4000-8000-000000000001';
const ENTRY = '00000000-0000-4000-8000-000000000002';
const STORAGE_PATH = `deal/${DEAL}/faq-upload/rent-roll.pdf`;

const responses: Record<string, unknown> = {
  '/rest/v1/lender_faq_entry': {
    account_id: 'account-1',
    deal_id: DEAL,
  },
  '/rest/v1/rpc/is_account_locked': false,
  '/rest/v1/lender_faq_upload': { storage_path: STORAGE_PATH },
  [`/storage/v1/object/upload/sign/data-room/${STORAGE_PATH}`]: {
    url: `/object/upload/sign/data-room/${STORAGE_PATH}?token=tok`,
  },
};

const client = createClient(GATEWAY, 'key', {
  auth: { persistSession: false },
  global: {
    fetch: async (url) =>
      Response.json(responses[new URL(String(url)).pathname]),
  },
});

vi.spyOn(client.auth, 'getUser').mockResolvedValue({
  data: {
    user: {
      id: 'user-1',
      app_metadata: {},
      user_metadata: {},
      aud: 'authenticated',
      created_at: '',
    },
  },
  error: null,
});

vi.mock('@odb/supabase/server', () => ({
  getSupabaseServerClient: () => client,
}));

vi.mock('@odb/supabase/admin', () => ({
  getSupabaseServerAdminClient: () => client,
}));

import { beginFaqUpload } from './manage';

it('gives the browser an upload path and token without the storage address', async () => {
  expect(
    await beginFaqUpload({ entryId: ENTRY, name: 'rent roll.pdf', size: 9 }),
  ).toEqual({
    ok: true,
    value: { uploadId: expect.any(String), path: STORAGE_PATH, token: 'tok' },
  });
});
