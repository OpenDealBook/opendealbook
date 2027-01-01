import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('@odb/next/actions', () => ({
  enhanceAction:
    (fn: (input: unknown, user: { id: string }) => Promise<unknown>) =>
    (input: unknown) =>
      fn(input, { id: 'user-1' }),
}));

vi.mock('@odb/supabase/server', () => ({
  getSupabaseServerClient: () => ({
    rpc: async () => ({ data: true, error: null }),
  }),
}));

import { createGeneratedLinks } from './actions';

const input = {
  accountId: 'account-1',
  docxPath: 'a/d/doc.docx',
  pdfPath: 'a/d/doc.pdf',
};

beforeEach(() => {
  vi.stubEnv('SUPABASE_URL', 'http://gateway.internal:8000');
  vi.stubEnv('SUPABASE_PUBLIC_URL', 'https://app.example/supabase');
  vi.stubEnv('SUPABASE_ANON_KEY', 'anon-key');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-role-key');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('gives the browser both generated files at the public Supabase URL', async () => {
  vi.stubGlobal('fetch', async () =>
    Response.json([
      { signedURL: '/object/sign/generated/a/d/doc.docx?token=t.1' },
      { signedURL: '/object/sign/generated/a/d/doc.pdf?token=t.2' },
    ]),
  );

  expect(await createGeneratedLinks(input)).toEqual({
    docxUrl:
      'https://app.example/supabase/storage/v1/object/sign/generated/a/d/doc.docx?token=t.1',
    pdfUrl:
      'https://app.example/supabase/storage/v1/object/sign/generated/a/d/doc.pdf?token=t.2',
  });
});

it('gives no link for a generated file storage cannot sign', async () => {
  vi.stubGlobal('fetch', async () =>
    Response.json([
      { signedURL: '/object/sign/generated/a/d/doc.docx?token=t.1' },
      { signedURL: null, error: 'Either the object does not exist' },
    ]),
  );

  expect(await createGeneratedLinks(input)).toMatchObject({ pdfUrl: null });
});
