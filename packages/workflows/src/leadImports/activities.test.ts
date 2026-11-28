import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { discoverLeadFiles } from './activities';

const TODAY = '2026-11-29';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${TODAY}T06:00:00Z`) });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('discoverLeadFiles', () => {
  it('fails only the registry file whose HEAD fails or whose date is malformed', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.includes('data.ny.gov')) return { ok: false, status: 503 };
        if (url.includes('data.pa.gov'))
          return {
            ok: true,
            headers: new Headers({ 'last-modified': 'not a date' }),
          };
        if (url.endsWith('/datasets/554/')) {
          return {
            ok: true,
            json: async () => ({
              data: { lastUpdated: '2026-10-23T10:26:00-05:00' },
            }),
          };
        }
        return {
          ok: true,
          headers: new Headers({
            'last-modified': 'Sun, 25 Oct 2026 11:28:27 GMT',
          }),
        };
      }),
    );

    const files = await discoverLeadFiles('state_registry');

    expect(
      files.map((file) => [
        ('dataset' in file && file.dataset) || file.url,
        'failure' in file ? file.failure : file.asOf,
      ]),
    ).toEqual([
      ...['NY', 'NY status', 'NY addresses'].map((dataset) => [
        dataset,
        expect.stringMatching(
          /^HEAD https:\/\/data\.ny\.gov\/resource\/.* answered 503$/,
        ),
      ]),
      ['CO', '2026-10-25'],
      ['PA', 'Last-Modified is not a date: not a date'],
      ['CT', '2026-10-25'],
      ['CT principals', '2026-10-25'],
      ['CT agents', '2026-10-25'],
      ['TX', '2026-10-25'],
      ['IA', '2026-10-23'],
      ['DC', '2026-10-25'],
      ['OR', '2026-10-25'],
      ['AK', TODAY],
      ['AK officials', TODAY],
      ['AK agents', TODAY],
    ]);
  });

  it('dates the Alaska files today without asking the Alaska server, which sends no Last-Modified', async () => {
    const requests: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        requests.push(`${init?.method ?? 'GET'} ${url}`);
        return {
          ok: true,
          headers: new Headers(),
          json: async () => ({
            data: { lastUpdated: '2026-10-23T10:26:00-05:00' },
          }),
        };
      }),
    );

    const files = await discoverLeadFiles('state_registry');

    expect(
      requests.filter((request) => request.includes('alaska.gov')),
    ).toEqual([]);
    expect(
      files.flatMap((file) =>
        'dataset' in file && file.dataset.startsWith('AK') && 'asOf' in file
          ? [[file.dataset, file.asOf]]
          : [],
      ),
    ).toEqual([
      ['AK', TODAY],
      ['AK officials', TODAY],
      ['AK agents', TODAY],
    ]);
  });
});
