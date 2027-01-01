import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import {
  cleanUp,
  provisionPerson,
  provisionTeam,
  type Person,
} from '@odb/seller-rooms/test-support/world.ts';

const world = vi.hoisted(() => ({
  signedInClient: null as unknown,
  teamId: '',
}));

vi.mock('@odb/supabase/server', () => ({
  getSupabaseServerClient: () => world.signedInClient,
}));
vi.mock('../layout', () => ({
  loadTeamWorkspace: async () => ({
    team: { id: world.teamId },
    permissions: ['deals.work'],
  }),
}));

import BrokersPage from './page';

const names = Array.from(
  { length: 51 },
  (_, index) => `Broker ${String(index + 1).padStart(2, '0')}`,
);

let owner: Person;
let idByName: Map<string | null, string>;

async function brokersOn(page: string) {
  const html = renderToStaticMarkup(
    await BrokersPage({
      params: Promise.resolve({ account: 'acme' }),
      searchParams: Promise.resolve({ page }),
    }),
  );

  return [
    ...html.matchAll(/href="\/home\/acme\/contacts\/([^"]+)">([^<]+)</g),
  ].map(([, id, name]) => ({ id, name }));
}

beforeAll(async () => {
  owner = await provisionPerson();
  world.signedInClient = owner.client;
  world.teamId = await provisionTeam(owner, 'Broker Partners');
  const { data: contacts } = await owner.client
    .from('contact')
    .insert(
      [...names].reverse().map((name) => ({ account_id: world.teamId, name })),
    )
    .select('id, name')
    .throwOnError();
  idByName = new Map(contacts.map(({ id, name }) => [name, id]));
  await owner.client
    .from('contact_relationship')
    .update({ is_broker: true })
    .eq('account_id', world.teamId)
    .throwOnError();
});

afterAll(async () => {
  await cleanUp([world.teamId]);
});

it('lists brokers by name with links to their profiles, 50 to a page', async () => {
  const expected = names.map((name) => ({ id: idByName.get(name), name }));

  expect(await brokersOn('1')).toEqual(expected.slice(0, 50));
  expect(await brokersOn('2')).toEqual(expected.slice(50));
});
