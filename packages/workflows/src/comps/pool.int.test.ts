import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { withHeldTransaction } from '@odb/supabase/test-support/two-sessions';

import {
  appendDealEvent,
  provisionAccount,
  seedDeal,
  type IntegrationAccount,
} from '../../test-support/integration-harness';
import { anonymizeClose } from './anonymizeClose';
import { detectDuplicates } from './detectDuplicates';
import { recordDealActivity } from './recordDealActivity';

let account: IntegrationAccount;
const poolCleanup: {
  table: 'comp_pool' | 'activity_pool';
  pseudonym: string;
}[] = [];
const regionCleanup: string[] = [];

const today = new Date().toISOString().slice(0, 10);

const DB_URL =
  process.env.SUPABASE_DB_URL ??
  'postgresql://postgres:postgres@127.0.0.1:54322/postgres';

beforeAll(async () => {
  account = await provisionAccount();
});

afterAll(async () => {
  for (const row of poolCleanup) {
    await account.admin.from(row.table).delete().eq('pseudonym', row.pseudonym);
  }
  for (const region of regionCleanup) {
    await account.admin.from('comp_pool').delete().eq('region', region);
    await account.admin.from('activity_pool').delete().eq('region', region);
  }
  await account.cleanup();
});

describe('recordDealActivity (integration)', () => {
  it('projects a banded activity_pool row and a key linking the pseudonym to the deal', async () => {
    const dealId = await seedDeal(
      account.admin,
      account.accountId,
      account.userId,
      {
        description: 'Activity deal',
        source: 'manual',
        stage: 'integration',
        asking_price: 900_000,
      },
    );
    await appendDealEvent(account.admin, {
      dealId,
      aggregateType: 'deal',
      aggregateId: dealId,
      eventType: 'deal.resolved',
      payload: { resolution: 'won', resolution_reason: 'completed' },
    });

    await recordDealActivity({ dealId, dealSeq: 1 });

    const { data: key } = await account.admin
      .from('activity_pool_key')
      .select('pseudonym, deal_id, account_id')
      .eq('deal_id', dealId)
      .single();

    expect(key?.account_id).toBe(account.accountId);
    poolCleanup.push({ table: 'activity_pool', pseudonym: key!.pseudonym });

    const { data: pool } = await account.admin
      .from('activity_pool')
      .select('asking_price_banded, confidence, furthest_stage, outcome')
      .eq('pseudonym', key!.pseudonym)
      .single();

    expect(pool).toMatchObject({
      asking_price_banded: 900_000,
      confidence: 'verified',
      furthest_stage: 'integration',
      outcome: 'won',
    });
  });
});

describe('anonymizeClose opt-in gating (integration)', () => {
  it('writes no comp_pool row when the account has not opted in, and a banded row once it has', async () => {
    const dealId = await seedDeal(
      account.admin,
      account.accountId,
      account.userId,
      {
        description: 'Opt-in deal',
        stage: 'integration',
        asking_price: 1_200_000,
        revenue_ttm: 800_000,
        sde_ttm: 300_000,
      },
    );
    await appendDealEvent(account.admin, {
      dealId,
      aggregateType: 'deal_milestone',
      aggregateId: crypto.randomUUID(),
      eventType: 'deal_milestone.set',
      payload: { kind: 'closing', target_on: null, actual_on: today },
    });

    await anonymizeClose({ dealId, dealSeq: 1 });

    const { data: noKey } = await account.admin
      .from('comp_pool_key')
      .select('id')
      .eq('deal_id', dealId);
    expect(noKey).toHaveLength(0);

    await account.admin
      .from('comp_pool_optin')
      .insert({ account_id: account.accountId, opted_in: true });

    await anonymizeClose({ dealId, dealSeq: 1 });

    const { data: key } = await account.admin
      .from('comp_pool_key')
      .select('pseudonym, account_id')
      .eq('deal_id', dealId)
      .single();
    expect(key?.account_id).toBe(account.accountId);
    poolCleanup.push({ table: 'comp_pool', pseudonym: key!.pseudonym });

    const { data: pool } = await account.admin
      .from('comp_pool')
      .select('sale_price_banded, revenue_banded, sde_banded, sde_multiple')
      .eq('pseudonym', key!.pseudonym)
      .single();

    expect(pool).toMatchObject({
      sale_price_banded: 1_200_000,
      revenue_banded: 800_000,
      sde_banded: 300_000,
    });
    expect(Number(pool!.sde_multiple)).toBeCloseTo(4, 5);
  });
});

async function seedOffer(
  dealId: string,
  prices: number[],
  closingEvent: 'offer.accepted' | 'offer.rejected' | null,
): Promise<void> {
  const offerId = crypto.randomUUID();
  await appendDealEvent(account.admin, {
    dealId,
    aggregateType: 'offer',
    aggregateId: offerId,
    eventType: 'offer.drafted',
  });
  for (const [index, price] of prices.entries()) {
    await appendDealEvent(account.admin, {
      dealId,
      aggregateType: 'offer',
      aggregateId: offerId,
      eventType: 'offer.version_added',
      payload: {
        version_id: crypto.randomUUID(),
        number: index + 1,
        author_side: index % 2 === 0 ? 'buyer' : 'seller',
        purchase_price: price,
        terms: {},
      },
    });
  }
  await appendDealEvent(account.admin, {
    dealId,
    aggregateType: 'offer',
    aggregateId: offerId,
    eventType: 'offer.submitted',
  });
  if (closingEvent !== null) {
    await appendDealEvent(account.admin, {
      dealId,
      aggregateType: 'offer',
      aggregateId: offerId,
      eventType: closingEvent,
    });
  }
}

async function dealWithRejectedThenAcceptedOffer(description: string) {
  const dealId = await seedDeal(
    account.admin,
    account.accountId,
    account.userId,
    {
      description,
      stage: 'integration',
      asking_price: 1_800_000,
      revenue_ttm: 900_000,
      sde_ttm: 350_000,
    },
  );
  await seedOffer(dealId, [2_000_000], 'offer.rejected');
  await seedOffer(dealId, [1_500_000, 1_400_000], 'offer.accepted');
  return dealId;
}

describe('comp prices come from the accepted offer only (integration)', () => {
  it('records the LOI price as the accepted version, not the highest price across offers', async () => {
    const dealId = await dealWithRejectedThenAcceptedOffer(
      'Accepted LOI activity deal',
    );

    await recordDealActivity({ dealId, dealSeq: 1 });

    const { data: key } = await account.admin
      .from('activity_pool_key')
      .select('pseudonym')
      .eq('deal_id', dealId)
      .single();
    poolCleanup.push({ table: 'activity_pool', pseudonym: key!.pseudonym });
    const { data: pool } = await account.admin
      .from('activity_pool')
      .select('loi_price_banded')
      .eq('pseudonym', key!.pseudonym)
      .single();

    expect(pool?.loi_price_banded).toBe(1_400_000);
  });

  it('records no LOI price while no offer is accepted', async () => {
    const dealId = await seedDeal(
      account.admin,
      account.accountId,
      account.userId,
      {
        description: 'Open offer activity deal',
        stage: 'integration',
        asking_price: 1_800_000,
      },
    );
    await seedOffer(dealId, [1_300_000], null);

    await recordDealActivity({ dealId, dealSeq: 1 });

    const { data: key } = await account.admin
      .from('activity_pool_key')
      .select('pseudonym')
      .eq('deal_id', dealId)
      .single();
    poolCleanup.push({ table: 'activity_pool', pseudonym: key!.pseudonym });
    const { data: pool } = await account.admin
      .from('activity_pool')
      .select('loi_price_banded')
      .eq('pseudonym', key!.pseudonym)
      .single();

    expect(pool?.loi_price_banded).toBeNull();
  });

  it('records the sale price as the accepted version, not the highest price across offers', async () => {
    const dealId = await dealWithRejectedThenAcceptedOffer(
      'Accepted close deal',
    );
    await appendDealEvent(account.admin, {
      dealId,
      aggregateType: 'deal_milestone',
      aggregateId: crypto.randomUUID(),
      eventType: 'deal_milestone.set',
      payload: { kind: 'closing', target_on: null, actual_on: today },
    });
    await account.admin
      .from('comp_pool_optin')
      .upsert({ account_id: account.accountId, opted_in: true });

    await anonymizeClose({ dealId, dealSeq: 1 });

    const { data: key } = await account.admin
      .from('comp_pool_key')
      .select('pseudonym')
      .eq('deal_id', dealId)
      .single();
    poolCleanup.push({ table: 'comp_pool', pseudonym: key!.pseudonym });
    const { data: pool } = await account.admin
      .from('comp_pool')
      .select('sale_price_banded')
      .eq('pseudonym', key!.pseudonym)
      .single();

    expect(pool?.sale_price_banded).toBe(1_400_000);
  });
});

describe('anonymizeClose 2-quarter hold (integration)', () => {
  it('holds a lost-to-other-buyer close until two quarters pass', async () => {
    const recent = await seedDeal(
      account.admin,
      account.accountId,
      account.userId,
      {
        description: 'Recent lost deal',
        stage: 'integration',
        asking_price: 1_000_000,
        revenue_ttm: 700_000,
        sde_ttm: 250_000,
      },
    );
    await appendDealEvent(account.admin, {
      dealId: recent,
      aggregateType: 'deal_milestone',
      aggregateId: crypto.randomUUID(),
      eventType: 'deal_milestone.set',
      payload: { kind: 'closing', target_on: null, actual_on: today },
    });
    await appendDealEvent(account.admin, {
      dealId: recent,
      aggregateType: 'deal',
      aggregateId: recent,
      eventType: 'deal.stage_changed',
      payload: { stage: 'integration', outcome_reason: 'lost_to_other_buyer' },
    });

    await anonymizeClose({ dealId: recent, dealSeq: 1 });

    const { data: heldKey } = await account.admin
      .from('comp_pool_key')
      .select('id')
      .eq('deal_id', recent);
    expect(heldKey).toHaveLength(0);

    const aged = await seedDeal(
      account.admin,
      account.accountId,
      account.userId,
      {
        description: 'Aged lost deal',
        stage: 'integration',
        asking_price: 1_000_000,
        revenue_ttm: 700_000,
        sde_ttm: 250_000,
      },
    );
    await appendDealEvent(account.admin, {
      dealId: aged,
      aggregateType: 'deal_milestone',
      aggregateId: crypto.randomUUID(),
      eventType: 'deal_milestone.set',
      payload: { kind: 'closing', target_on: null, actual_on: '2024-01-01' },
    });
    await appendDealEvent(account.admin, {
      dealId: aged,
      aggregateType: 'deal',
      aggregateId: aged,
      eventType: 'deal.stage_changed',
      payload: { stage: 'integration', outcome_reason: 'lost_to_other_buyer' },
    });

    await anonymizeClose({ dealId: aged, dealSeq: 1 });

    const { data: releasedKey } = await account.admin
      .from('comp_pool_key')
      .select('pseudonym')
      .eq('deal_id', aged)
      .single();
    expect(releasedKey?.pseudonym).toBeTruthy();
    poolCleanup.push({ table: 'comp_pool', pseudonym: releasedKey!.pseudonym });
  });
});

describe('detectDuplicates (integration)', () => {
  it('auto-flags a matching source_url by appending deal.duplicate_flagged', async () => {
    const original = await seedDeal(
      account.admin,
      account.accountId,
      account.userId,
      {
        description: 'Original listing',
        source_url: 'https://example.com/listing/alpha',
      },
    );
    const copy = await seedDeal(
      account.admin,
      account.accountId,
      account.userId,
      {
        description: 'Copied listing',
        source_url: 'https://example.com/listing/alpha',
      },
    );

    await detectDuplicates({ dealId: copy });

    const { data: events } = await account.admin
      .from('deal_event')
      .select('event_type, payload')
      .eq('deal_id', copy)
      .eq('event_type', 'deal.duplicate_flagged');

    expect(events).toHaveLength(1);
    expect(events![0]!.payload).toMatchObject({ duplicate_of: original });
  });

  it('records a description match as a duplicate_candidate', async () => {
    const first = await seedDeal(
      account.admin,
      account.accountId,
      account.userId,
      {
        description: 'Harbor Freight Bookkeeping',
      },
    );
    const second = await seedDeal(
      account.admin,
      account.accountId,
      account.userId,
      {
        description: 'Harbor Freight Bookkeeping',
      },
    );

    await detectDuplicates({ dealId: second });

    const { data: candidates } = await account.admin
      .from('duplicate_candidate')
      .select('candidate_deal_id, signal, score')
      .eq('deal_id', second);

    expect(candidates).toHaveLength(1);
    expect(candidates![0]).toMatchObject({
      candidate_deal_id: first,
      signal: 'description',
    });
    expect(Number(candidates![0]!.score)).toBeCloseTo(0.5, 5);
  });
});

describe('k-anonymity read surface (integration)', () => {
  it('hides raw pools from tenants and exposes only aggregate buckets at or above the minimum', async () => {
    const region = `ZZ-${crypto.randomUUID().slice(0, 8)}`;
    regionCleanup.push(region);

    const bucketRow = (ordinal: number) => ({
      pseudonym: `${region}-${ordinal}`,
      region,
      naics3: '541',
      industry_short: 'CPA Firm',
      close_quarter: '2025-Q1',
      sale_price_banded: 1_000_000 + ordinal * 10_000,
      revenue_banded: 700_000,
      sde_banded: 250_000,
      sde_multiple: 4,
      outcome: 'won',
    });

    for (let i = 0; i < 4; i += 1) {
      await account.admin.from('comp_pool').insert(bucketRow(i));
    }

    const tenantBase = await account.user
      .from('comp_pool')
      .select('id')
      .eq('region', region);
    expect(tenantBase.error).not.toBeNull();

    const tenantKey = await account.user
      .from('comp_pool_key')
      .select('id')
      .limit(1);
    expect(tenantKey.error).not.toBeNull();

    const tenantActivityBase = await account.user
      .from('activity_pool')
      .select('id')
      .limit(1);
    expect(tenantActivityBase.error).not.toBeNull();

    const belowMin = await account.user
      .from('comp_pool_public')
      .select('region, n')
      .eq('region', region);
    expect(belowMin.error).toBeNull();
    expect(belowMin.data).toHaveLength(0);

    await account.admin.from('comp_pool').insert(bucketRow(4));

    const atMin = await account.user
      .from('comp_pool_public')
      .select('*')
      .eq('region', region);
    expect(atMin.error).toBeNull();
    expect(atMin.data).toHaveLength(1);

    const bucket = atMin.data![0];
    expect(Number(bucket.n)).toBe(5);
    expect(bucket).toHaveProperty('median_sale_price');
    expect(bucket).toHaveProperty('median_sde_multiple');
    expect(bucket).not.toHaveProperty('pseudonym');
    expect(bucket).not.toHaveProperty('sale_price_banded');
  });
});

describe('relay consumers when the deal is deleted after the batch was read (integration)', () => {
  async function deletedDealId() {
    const owner = await provisionAccount();
    const dealId = await seedDeal(owner.admin, owner.accountId, owner.userId, {
      description: 'Deleted before its relay event is consumed',
    });
    await owner.admin
      .from('accounts')
      .delete()
      .eq('id', owner.accountId)
      .throwOnError();
    await owner.cleanup();
    return dealId;
  }

  it('detectDuplicates skips the event instead of failing', async () => {
    await expect(
      detectDuplicates({ dealId: await deletedDealId() }),
    ).resolves.toBeUndefined();
  });

  it('recordDealActivity skips the event instead of failing', async () => {
    await expect(
      recordDealActivity({ dealId: await deletedDealId(), dealSeq: 1 }),
    ).resolves.toBeUndefined();
  });

  it('anonymizeClose skips the event instead of failing', async () => {
    await expect(
      anonymizeClose({ dealId: await deletedDealId(), dealSeq: 1 }),
    ).resolves.toBeUndefined();
  });
});

describe('pool pseudonyms after a keyed deal is deleted (integration)', () => {
  it('numbers a new deal past every pseudonym still in use', async () => {
    const owner = await provisionAccount();
    const deletedDeal = await seedDeal(
      owner.admin,
      owner.accountId,
      owner.userId,
      {
        description: 'Keyed then deleted',
      },
    );
    await recordDealActivity({ dealId: deletedDeal, dealSeq: 1 });
    const keptDeal = await seedDeal(
      account.admin,
      account.accountId,
      account.userId,
      {
        description: 'Keyed and kept',
      },
    );
    await recordDealActivity({ dealId: keptDeal, dealSeq: 1 });
    await owner.admin
      .from('accounts')
      .delete()
      .eq('id', owner.accountId)
      .throwOnError();
    await owner.cleanup();

    const newDeal = await seedDeal(
      account.admin,
      account.accountId,
      account.userId,
      {
        description: 'Keyed after a deletion',
      },
    );
    await recordDealActivity({ dealId: newDeal, dealSeq: 1 });

    const { data: keys } = await account.admin
      .from('activity_pool_key')
      .select('pseudonym')
      .in('deal_id', [keptDeal, newDeal])
      .throwOnError();
    expect(new Set(keys!.map((key) => key.pseudonym)).size).toBe(2);
  });
});

describe('pool writes when the team delete commits mid-run (integration)', () => {
  async function seedTeamDeal() {
    const owner = await provisionAccount();
    const industry = `Team gone ${crypto.randomUUID()}`;
    const { data } = await owner.admin
      .from('industry')
      .insert({ account_id: owner.accountId, name: industry })
      .select('id')
      .single()
      .throwOnError();
    const dealId = await seedDeal(owner.admin, owner.accountId, owner.userId, {
      description: 'Team deleted while its pool key is written',
      industry_id: data.id,
      asking_price: 1_100_000,
      revenue_ttm: 750_000,
      sde_ttm: 275_000,
    });
    return { owner, dealId, industry };
  }

  async function runWhileTeamDeleteCommits(
    owner: IntegrationAccount,
    keyInsertRpc: string,
    work: () => Promise<void>,
  ) {
    try {
      await withHeldTransaction({
        connectionString: DB_URL,
        hold: {
          text: 'delete from public.accounts where id = $1',
          values: [owner.accountId],
        },
        waiterQueryContains: keyInsertRpc,
        work,
      });
    } finally {
      await owner.cleanup();
    }
  }

  async function deletePoolRowsFor(
    poolTable: 'activity_pool' | 'comp_pool',
    industry: string,
  ) {
    const { data } = await account.admin
      .from(poolTable)
      .delete()
      .eq('industry_short', industry)
      .select('id')
      .throwOnError();
    return data.length;
  }

  it('recordDealActivity logs the skip and writes no activity_pool row once the team is gone', async () => {
    const { owner, dealId, industry } = await seedTeamDeal();
    const info = vi.spyOn(console, 'info');

    await runWhileTeamDeleteCommits(owner, 'insert_activity_pool_key', () =>
      recordDealActivity({ dealId, dealSeq: 1 }),
    );

    expect(info).toHaveBeenCalledWith(
      `[recordDealActivity] skipping relay event; team for deal ${dealId} no longer exists`,
    );
    info.mockRestore();
    expect(await deletePoolRowsFor('activity_pool', industry)).toBe(0);
  });

  it('anonymizeClose logs the skip and writes no comp_pool row once the team is gone', async () => {
    const { owner, dealId, industry } = await seedTeamDeal();
    await owner.admin
      .from('comp_pool_optin')
      .insert({ account_id: owner.accountId, opted_in: true })
      .throwOnError();
    const info = vi.spyOn(console, 'info');

    await runWhileTeamDeleteCommits(owner, 'insert_comp_pool_key', () =>
      anonymizeClose({ dealId, dealSeq: 1 }),
    );

    expect(info).toHaveBeenCalledWith(
      `[anonymizeClose] skipping relay event; team for deal ${dealId} no longer exists`,
    );
    info.mockRestore();
    expect(await deletePoolRowsFor('comp_pool', industry)).toBe(0);
  });
});

describe('withHeldTransaction (integration)', () => {
  it('fails fast with the SQLSTATE when its held lock is never granted', async () => {
    const lockKey = Math.floor(Math.random() * 1_000_000_000);
    const blocker = new pg.Client({ connectionString: DB_URL });
    await blocker.connect();
    await blocker.query('begin');
    await blocker.query('select pg_advisory_xact_lock($1)', [lockKey]);
    try {
      await expect(
        withHeldTransaction({
          connectionString: DB_URL,
          hold: { text: 'select pg_advisory_xact_lock($1)', values: [lockKey] },
          waiterQueryContains: 'never runs',
          work: async () => {},
        }),
      ).rejects.toThrow('SQLSTATE 55P03');
    } finally {
      await blocker.end();
    }
  });

  it('fails fast when the work never waits on the held lock', async () => {
    await expect(
      withHeldTransaction({
        connectionString: DB_URL,
        hold: { text: 'select 1' },
        waiterQueryContains: 'never waits',
        work: async () => {},
      }),
    ).rejects.toThrow(
      'no session waited on a lock for a query matching "never waits" within 10000ms',
    );
  });

  it('keeps the original error when the holder connection dies', async () => {
    await expect(
      withHeldTransaction({
        connectionString: DB_URL,
        hold: { text: 'select pg_terminate_backend(pg_backend_pid())' },
        waiterQueryContains: 'never runs',
        work: async () => {},
      }),
    ).rejects.toThrow('SQLSTATE 57P01');
  });

  it('matches the waiting query as a plain substring, not a LIKE pattern', async () => {
    const lockKey = Math.floor(Math.random() * 1_000_000_000);
    let waiting: Promise<void> = Promise.resolve();
    await expect(
      withHeldTransaction({
        connectionString: DB_URL,
        hold: { text: 'select pg_advisory_xact_lock($1)', values: [lockKey] },
        waiterQueryContains: 'pool_key_x',
        work: async () => {
          const waiter = new pg.Client({ connectionString: DB_URL });
          await waiter.connect();
          waiting = waiter
            .query("select pg_advisory_xact_lock($1), 'poolXkey_x'", [lockKey])
            .then(() => waiter.end());
        },
      }),
    ).rejects.toThrow(
      'no session waited on a lock for a query matching "pool_key_x" within 10000ms',
    );
    await waiting;
  });
});
