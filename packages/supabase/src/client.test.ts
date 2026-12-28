import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { getSupabaseServerClient } from './server';

const requests: { url: string; apiKey: string | null }[] = [];
let sessionCookies: { name: string; value: string }[] = [];

vi.mock('next/headers', () => ({
  cookies: async () => ({ getAll: () => sessionCookies, set: () => {} }),
}));

function stubPage({ origin, anonKey }: { origin: string; anonKey: string }) {
  const document = {
    cookie: '',
    documentElement: { dataset: { supabaseAnonKey: anonKey } },
  };
  vi.stubGlobal('document', document);
  vi.stubGlobal('window', { document, location: new URL(origin) });

  return document;
}

beforeEach(() => {
  vi.resetModules();
  requests.length = 0;
  sessionCookies = [];
  vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
    requests.push({
      url: input,
      apiKey: new Headers(init.headers).get('apikey'),
    });

    return Response.json([]);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('sends browser queries to /supabase on the page origin with the anon key the page carries', async () => {
  stubPage({
    origin: 'https://deals.example.com/home?tab=open',
    anonKey: 'page-anon-key',
  });
  const { getSupabaseBrowserClient } = await import('./client');

  await getSupabaseBrowserClient().from('accounts').select().throwOnError();

  expect(requests).toEqual([
    {
      url: 'https://deals.example.com/supabase/rest/v1/accounts?select=*',
      apiKey: 'page-anon-key',
    },
  ]);
});

it('gives client components a client while they render on the server', async () => {
  vi.stubEnv('SUPABASE_URL', 'http://gateway.internal:8000');
  vi.stubEnv('SUPABASE_ANON_KEY', 'runtime-anon-key');
  const { getSupabaseBrowserClient } = await import('./client');

  await getSupabaseBrowserClient().from('accounts').select().throwOnError();

  expect(requests).toEqual([
    {
      url: 'http://gateway.internal:8000/rest/v1/accounts?select=*',
      apiKey: 'runtime-anon-key',
    },
  ]);
});

it('signs the browser in to a session the server can read', async () => {
  const page = stubPage({
    origin: 'https://deals.example.com',
    anonKey: 'page-anon-key',
  });
  vi.stubGlobal('fetch', async () =>
    Response.json({
      access_token: 'browser-access-token',
      refresh_token: 'browser-refresh-token',
      token_type: 'bearer',
      expires_in: 3600,
      user: { id: 'user-1' },
    }),
  );
  const { getSupabaseBrowserClient } = await import('./client');
  await getSupabaseBrowserClient().auth.signInWithPassword({
    email: 'buyer@example.com',
    password: 'password',
  });
  const [name, value] = page.cookie.split(';')[0]!.split('=');
  sessionCookies = [{ name: name!, value: value! }];
  vi.unstubAllGlobals();
  vi.stubEnv('SUPABASE_URL', 'http://gateway.internal:8000');
  vi.stubEnv('SUPABASE_ANON_KEY', 'runtime-anon-key');

  const { data } = await getSupabaseServerClient().auth.getSession();

  expect(data.session?.access_token).toBe('browser-access-token');
});
