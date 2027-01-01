import { afterEach, expect, it, vi } from 'vitest';

import {
  getSupabaseServerAdminClient,
  getSupabaseServerClient,
} from './server';

import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

vi.mock('next/headers', () => ({
  cookies: async () => ({ getAll: () => [], set: () => {} }),
}));

async function startGateway() {
  const apiKeys: unknown[] = [];
  const gateway = createServer((request, response) => {
    apiKeys.push(request.headers.apikey);
    response.setHeader('content-type', 'application/json');
    response.end('[]');
  }).listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  const { port } = gateway.address() as AddressInfo;

  return { gateway, apiKeys, url: `http://127.0.0.1:${port}` };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

it('sends server queries to SUPABASE_URL with SUPABASE_ANON_KEY', async () => {
  const { gateway, apiKeys, url } = await startGateway();
  vi.stubEnv('SUPABASE_URL', url);
  vi.stubEnv('SUPABASE_ANON_KEY', 'runtime-anon-key');

  await getSupabaseServerClient().from('accounts').select().throwOnError();

  expect(apiKeys).toEqual(['runtime-anon-key']);
  gateway.close();
});

it('sends admin queries to SUPABASE_URL with the service role key', async () => {
  const { gateway, apiKeys, url } = await startGateway();
  vi.stubEnv('SUPABASE_URL', url);
  vi.stubEnv('SUPABASE_ANON_KEY', 'runtime-anon-key');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'runtime-service-role-key');

  await getSupabaseServerAdminClient().from('accounts').select().throwOnError();

  expect(apiKeys).toEqual(['runtime-service-role-key']);
  gateway.close();
});
