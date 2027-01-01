import {
  getRewrittenUrl,
  isRewrite,
  unstable_doesMiddlewareMatch,
} from 'next/experimental/testing/server';
import { NextRequest, NextResponse } from 'next/server';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

vi.mock('next-intl/middleware', () => ({
  default: () => (request: NextRequest) =>
    NextResponse.next({ request: { headers: new Headers(request.headers) } }),
}));

vi.mock('~/i18n/routing', () => ({ routing: {} }));

import { SESSION_COOKIE } from '@odb/supabase';

import proxy, { config } from './proxy';

beforeEach(() => {
  vi.stubEnv('SUPABASE_URL', 'http://supabase.test');
  vi.stubEnv('SUPABASE_ANON_KEY', 'runtime-anon-key');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

async function requestThroughGateway(path: string) {
  const received: unknown[] = [];
  const gateway = createServer((request, response) => {
    received.push(request.url);
    response.end(`gateway served ${request.url}`);
  }).listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  const { port } = gateway.address() as AddressInfo;
  vi.stubEnv('SUPABASE_URL', `http://127.0.0.1:${port}`);

  const proxied = await proxy(new NextRequest(`http://localhost${path}`));
  const response = isRewrite(proxied)
    ? await fetch(getRewrittenUrl(proxied)!)
    : proxied;
  gateway.close();

  return { received, response };
}

describe('proxy', () => {
  it('forwards the request path and query to server components as x-request-path', async () => {
    const response = await proxy(
      new NextRequest('http://localhost/home/acme/members?tab=open'),
    );

    expect(response.headers.get('x-middleware-request-x-request-path')).toBe(
      '/home/acme/members?tab=open',
    );
  });

  it('refreshes an expired session at SUPABASE_URL with SUPABASE_ANON_KEY', async () => {
    const asked: unknown[] = [];
    const gateway = createServer((request, response) => {
      asked.push([request.url, request.headers.apikey]);
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          access_token: 'fresh-access-token',
          refresh_token: 'fresh-refresh-token',
          token_type: 'bearer',
          expires_in: 3600,
          user: { id: 'user-1' },
        }),
      );
    }).listen(0, '127.0.0.1');
    await once(gateway, 'listening');
    const { port } = gateway.address() as AddressInfo;
    vi.stubEnv('SUPABASE_URL', `http://127.0.0.1:${port}`);
    const expired = Buffer.from(
      JSON.stringify({
        access_token: 'stale-access-token',
        refresh_token: 'stale-refresh-token',
        token_type: 'bearer',
        expires_at: 1,
        user: { id: 'user-1' },
      }),
    ).toString('base64url');

    const response = await proxy(
      new NextRequest('http://localhost/home', {
        headers: { cookie: `${SESSION_COOKIE}=base64-${expired}` },
      }),
    );

    expect(asked[0]).toEqual([
      '/auth/v1/token?grant_type=refresh_token',
      'runtime-anon-key',
    ]);
    expect(response.cookies.get(SESSION_COOKIE)?.value).toMatch(/^base64-/);
    gateway.close();
  });

  it.each([
    '/auth/v1/user',
    '/rest/v1/deals?select=id',
    '/rest/v1/items?select=a%2Fb',
    '/storage/v1/object/public/account_image/logo.png',
    '/realtime/v1/websocket',
  ])('serves /supabase%s from the Supabase gateway', async (path) => {
    const { received, response } = await requestThroughGateway(
      `/supabase${path}`,
    );

    expect(received).toEqual([path]);
    expect(await response.text()).toBe(`gateway served ${path}`);
  });

  it.each([
    '/supabase/pg/tables',
    '/supabase/',
    '/supabase/auth/x',
    '/supabase/storage/x',
    '/supabase/auth/..%2fpg/tables',
    '/supabase/auth/v1/..%2f..%2fpg/tables',
    '/supabase/storage/v1/object/a%2Fb',
    '/supabase/rest/v1/x%5Cy',
  ])(
    'answers %s with 404 without reaching the Supabase gateway',
    async (path) => {
      const { received, response } = await requestThroughGateway(path);

      expect(received).toEqual([]);
      expect(response.status).toBe(404);
      expect(await response.text()).toBe('');
    },
  );

  it('handles storage files whose names look like static assets', () => {
    expect(
      unstable_doesMiddlewareMatch({
        config,
        url: '/supabase/storage/v1/object/public/account_image/logo.png',
      }),
    ).toBe(true);
  });
});
