import type { SupabaseClient } from '@supabase/supabase-js';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { Database } from '@odb/supabase';

import {
  provisionAccount,
  seedDeal,
  type IntegrationAccount,
} from '../../../../../../packages/workflows/test-support/integration-harness';
import { canDraftReplies } from './lender-draft-access';

let team: IntegrationAccount;
let unconnected: IntegrationAccount;
let viewer: IntegrationAccount;
let dealId: string;
let unconnectedDealId: string;

function asUser(account: IntegrationAccount) {
  return account.user as SupabaseClient<Database>;
}

async function setTrialEnd(daysFromNow: number) {
  await team.admin
    .from('accounts')
    .update({
      trial_ends_at: new Date(
        Date.now() + daysFromNow * 86_400_000,
      ).toISOString(),
    })
    .eq('id', team.accountId)
    .throwOnError();
}

beforeAll(async () => {
  [team, unconnected, viewer] = await Promise.all([
    provisionAccount(),
    provisionAccount(),
    provisionAccount(),
  ]);
  await team.admin
    .from('accounts_memberships')
    .insert({
      user_id: viewer.userId,
      account_id: team.accountId,
      account_role: 'viewer',
    })
    .throwOnError();
  await team.user
    .rpc('save_llm_endpoint', {
      p_account_id: team.accountId,
      p_provider: 'openai_compatible',
      p_model: 'team-chat',
      p_base_url: 'https://llm.example.test/v1',
      p_api_key: 'sk-vault',
      p_embedding_model: 'team-embed',
      p_input_price_per_mtok: 2,
      p_cached_input_price_per_mtok: 1,
      p_output_price_per_mtok: 4,
    })
    .throwOnError();
  dealId = await seedDeal(team.admin, team.accountId, team.userId, {
    description: 'Acme Plumbing',
  });
  unconnectedDealId = await seedDeal(
    unconnected.admin,
    unconnected.accountId,
    unconnected.userId,
    { description: 'Gamma Electric' },
  );
});

afterAll(async () => {
  await team.admin
    .from('accounts_memberships')
    .delete()
    .eq('user_id', viewer.userId)
    .eq('account_id', team.accountId)
    .throwOnError();
  for (const account of [team, unconnected, viewer]) {
    await account.admin.from('accounts').delete().eq('id', account.accountId);
    await account.cleanup();
  }
});

describe('canDraftReplies', () => {
  it('lets a team member who works the deal draft with the team provider', async () => {
    expect(await canDraftReplies(asUser(team), dealId)).toBe(true);
  });

  it('refuses a team member without work permission on the deal', async () => {
    expect(await canDraftReplies(asUser(viewer), dealId)).toBe(false);
  });

  it('refuses a locked team', async () => {
    await setTrialEnd(-1);

    const allowed = await canDraftReplies(asUser(team), dealId);

    await setTrialEnd(1);
    expect(allowed).toBe(false);
  });

  it('refuses a team with no AI provider', async () => {
    expect(await canDraftReplies(asUser(unconnected), unconnectedDealId)).toBe(
      false,
    );
  });
});
