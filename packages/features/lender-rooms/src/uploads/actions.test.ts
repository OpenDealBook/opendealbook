import { createClient } from '@supabase/supabase-js';

import { expect, it, vi } from 'vitest';

const GATEWAY = 'http://gateway.internal:8000';
const DEAL = '00000000-0000-4000-8000-000000000001';
const FOLDER = '00000000-0000-4000-8000-000000000002';
const UPLOAD = '00000000-0000-4000-8000-000000000003';
const STORAGE_PATH = `deal/${DEAL}/rent-roll.pdf`;

const responses: Record<string, unknown> = {
  '/rest/v1/deal': { account_id: 'account-1' },
  '/rest/v1/rpc/manages_deal_in_account': true,
  '/rest/v1/lender_package': { master_folder_id: FOLDER },
  '/rest/v1/rpc/is_account_locked': false,
  '/rest/v1/lender_upload': { id: UPLOAD, storage_path: STORAGE_PATH },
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

import { beginUpload } from './actions';

it('gives the browser an upload path and token without the storage address', async () => {
  expect(
    await beginUpload({
      dealId: DEAL,
      folderId: FOLDER,
      name: 'rent roll.pdf',
      size: 9,
    }),
  ).toEqual({
    ok: true,
    value: { uploadId: UPLOAD, path: STORAGE_PATH, token: 'tok' },
  });
});
