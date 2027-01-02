import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import {
  admin,
  cleanUp,
  newDeal,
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
vi.mock('../../layout', () => ({
  loadTeamWorkspace: async () => ({
    team: { id: world.teamId },
    permissions: ['deals.work'],
  }),
}));

import ContactPage from './page';

let owner: Person;
let member: Person;
let counsel: Person;
let otherTeamId: string;
let contactId: string;
let olderDealId: string;
let newerDealId: string;

const NOT_FOUND = 'NEXT_HTTP_ERROR_FALLBACK;404';

async function open(id = contactId) {
  return renderToStaticMarkup(
    await ContactPage({
      params: Promise.resolve({ account: 'acme', contactId: id }),
    }),
  );
}

beforeAll(async () => {
  owner = await provisionPerson();
  member = await provisionPerson();
  counsel = await provisionPerson();
  world.teamId = await provisionTeam(owner, 'Profile Partners');
  otherTeamId = await provisionTeam(owner, 'Other Partners');
  await admin
    .from('accounts_memberships')
    .insert([
      {
        account_id: world.teamId,
        user_id: member.userId,
        account_role: 'member',
      },
      {
        account_id: world.teamId,
        user_id: counsel.userId,
        account_role: 'counsel',
      },
    ])
    .throwOnError();
  await admin
    .from('accounts')
    .update({ name: 'Ada Owner' })
    .eq('primary_owner_user_id', owner.userId)
    .eq('is_personal_account', true)
    .throwOnError();
  olderDealId = await newDeal(world.teamId, owner);
  newerDealId = await newDeal(world.teamId, owner);
  const { data: contact } = await owner.client
    .from('contact')
    .insert({
      account_id: world.teamId,
      name: 'Bea Contact',
      email: 'bea@main.test',
    })
    .select('id')
    .single()
    .throwOnError();
  contactId = contact.id;
  await owner.client
    .from('deal_contact')
    .insert(
      [newerDealId, olderDealId].map((dealId) => ({
        account_id: world.teamId,
        deal_id: dealId,
        contact_id: contactId,
        role: 'cpa' as const,
        side: 'seller' as const,
      })),
    )
    .throwOnError();
});

afterAll(async () => {
  await cleanUp([world.teamId, otherTeamId]);
});

it("shows a teammate the contact with its owner's name and its deals", async () => {
  world.signedInClient = member.client;

  const html = await open();

  for (const text of [
    'Bea Contact',
    'bea@main.test',
    'Ada Owner',
    'Seller room deal',
    'CPA',
  ]) {
    expect(html).toContain(text);
  }
});

it('lists the newest deal first', async () => {
  world.signedInClient = member.client;

  const html = await open();

  expect(
    [...html.matchAll(/\/home\/acme\/deals\/([^"]+)/g)].map(([, id]) => id),
  ).toEqual([newerDealId, olderDealId]);
});

it('is not found for in-house counsel', async () => {
  world.signedInClient = counsel.client;

  await expect(open()).rejects.toThrow(NOT_FOUND);
});

it.each([
  ['an id no contact has', crypto.randomUUID()],
  ['a malformed id', 'not-an-id'],
])('is not found for %s', async (_, id) => {
  world.signedInClient = member.client;

  await expect(open(id)).rejects.toThrow(NOT_FOUND);
});

it("is not found on another team's page", async () => {
  world.signedInClient = owner.client;
  const teamId = world.teamId;
  world.teamId = otherTeamId;

  await expect(open()).rejects.toThrow(NOT_FOUND);
  world.teamId = teamId;
});
