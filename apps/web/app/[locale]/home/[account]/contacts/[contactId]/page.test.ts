import { expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('not found');
  },
}));
vi.mock('../../layout', () => ({
  loadTeamWorkspace: async () => ({
    team: { id: 'team-1' },
    permissions: ['deals.manage', 'members.manage'],
  }),
}));
vi.mock('@odb/supabase/server', () => ({
  getSupabaseServerClient: () => {
    throw new Error('read the database');
  },
}));

import Page from './page';

it('is not found, before any data is read, without deals.work', async () => {
  await expect(
    Page({
      params: Promise.resolve({
        account: 'acme',
        contactId: 'c4000000-0000-4000-8000-000000000001',
      }),
    }),
  ).rejects.toThrow('not found');
});
