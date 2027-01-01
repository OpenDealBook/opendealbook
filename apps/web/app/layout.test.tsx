import type { ReactNode } from 'react';

import 'next/dist/server/node-environment-baseline';
import { INFINITE_CACHE } from 'next/dist/lib/constants';
import { workAsyncStorage } from 'next/dist/server/app-render/work-async-storage.external';
import { workUnitAsyncStorage } from 'next/dist/server/app-render/work-unit-async-storage.external';
import { createWorkStore } from 'next/dist/server/async-storage/work-store';

import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';

import RootLayout from './layout';

vi.mock('next/server', () => ({ connection: async () => {} }));
vi.mock('~/app/fonts', () => ({ fontVariables: '' }));
vi.mock('~/app/globals.css', () => ({}));
vi.mock('~/components/analytics-provider', () => ({
  AnalyticsProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('~/components/analytics-route-tracker', () => ({
  AnalyticsRouteTracker: () => null,
}));
vi.mock('~/components/root-providers', () => ({
  RootProviders: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('~/config/app.config', () => ({
  default: { name: 'OpenDealbook', url: 'http://localhost:3000', locale: 'en' },
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

it('hands the browser the anon key the server runs with', async () => {
  vi.stubEnv('SUPABASE_ANON_KEY', 'runtime-anon-key');

  const html = renderToStaticMarkup(await RootLayout({ children: 'page' }));

  expect(html).toContain('data-supabase-anon-key="runtime-anon-key"');
});

it('leaves the anon key out of HTML prerendered at build time', async () => {
  vi.stubEnv('SUPABASE_ANON_KEY', 'build-time-anon-key');
  vi.doUnmock('next/server');
  vi.resetModules();
  const { default: PrerenderedLayout } = await import('./layout');

  const buildStore = createWorkStore({
    page: '/page',
    buildId: 'build',
    deploymentId: '',
    previouslyRevalidatedTags: [],
    renderOpts: {
      cacheComponents: false,
      cacheLifeProfiles: { default: { stale: 0, revalidate: 0, expire: 0 } },
      experimental: {
        authInterrupts: false,
        isRoutePPREnabled: false,
        useCacheTimeout: 0,
      },
      isBuildTimePrerendering: true,
      onAfterTaskError: undefined,
      onClose: () => {},
      staticPageGenerationTimeout: 60,
      supportsDynamicResponse: false,
      validationLevel: 'warning',
      waitUntil: undefined,
    },
  });
  const prerender = workAsyncStorage.run(buildStore, () =>
    workUnitAsyncStorage.run(
      {
        type: 'prerender-legacy',
        phase: 'render',
        rootParams: {},
        implicitTags: { tags: [], expirationsByCacheKind: new Map() },
        revalidate: INFINITE_CACHE,
        expire: INFINITE_CACHE,
        stale: INFINITE_CACHE,
        tags: [],
      },
      async () =>
        renderToStaticMarkup(await PrerenderedLayout({ children: 'page' })),
    ),
  );

  await expect(prerender).rejects.toMatchObject({
    digest: 'DYNAMIC_SERVER_USAGE',
  });
});
