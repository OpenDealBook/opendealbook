import pg from 'pg';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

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
      payload: { resolution: 'won', resolution_reason: 'closed' },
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

    await resolveDeal(dealId, 'won');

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

  it('writes no comp and logs the skip when the account has opted out', async () => {
    const owner = await provisionAccount();
    const { dealId, industry } = await seedClosedDeal(owner);
    await owner.admin
      .from('comp_pool_optin')
      .update({ opted_in: false })
      .eq('account_id', owner.accountId)
      .throwOnError();
    const info = vi.spyOn(console, 'info');

    await anonymizeClose({ dealId, dealSeq: 1 });

    const { data: keys } = await owner.admin
      .from('comp_pool_key')
      .select('pseudonym')
      .eq('deal_id', dealId)
      .throwOnError();
    const rows = await deleteAndReturnPoolRows('comp_pool', industry);
    await owner.cleanup();
    expect(keys).toEqual([]);
    expect(rows).toEqual([]);
    expect(info).toHaveBeenCalledWith(
      `[anonymizeClose] skipping relay event; the team of deal ${dealId} has not opted in`,
    );
    info.mockRestore();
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
    await resolveDeal(dealId, 'won');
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

async function resolveDeal(
  dealId: string,
  resolution: 'won' | 'lost',
  resolutionReason = 'closed',
) {
  await appendDealEvent(account.admin, {
    dealId,
    aggregateType: 'deal',
    aggregateId: dealId,
    eventType: 'deal.resolved',
    payload: { resolution, resolution_reason: resolutionReason },
  });
}

const activityWorker = {
  name: 'recordDealActivity',
  run: recordDealActivity,
  poolTable: 'activity_pool',
  priceColumn: 'asking_price_banded',
  emptyRow: {
    region: null,
    naics3: null,
    industry_short: null,
    created_quarter: null,
    confidence: null,
    asking_price_banded: null,
    loi_price_banded: null,
    furthest_stage: null,
    outcome: null,
    outcome_reason: null,
    loss_reason: null,
  },
} as const;

const compWorker = {
  name: 'anonymizeClose',
  run: anonymizeClose,
  poolTable: 'comp_pool',
  priceColumn: 'sale_price_banded',
  emptyRow: {
    region: null,
    naics3: null,
    industry_short: null,
    close_quarter: null,
    sale_price_banded: null,
    revenue_banded: null,
    sde_banded: null,
    sde_multiple: null,
    outcome: null,
  },
} as const;

const workers = [activityWorker, compWorker];

async function optIn(owner: IntegrationAccount) {
  await owner.admin
    .from('comp_pool_optin')
    .upsert(
      { account_id: owner.accountId, opted_in: true },
      { onConflict: 'account_id' },
    )
    .throwOnError();
}

async function seedClosedDeal(
  owner: IntegrationAccount,
  closedOn = '2025-02-10',
) {
  const industry = `Closed ${crypto.randomUUID()}`;
  const { data: industryRow } = await owner.admin
    .from('industry')
    .insert({ account_id: owner.accountId, name: industry })
    .select('id')
    .single()
    .throwOnError();
  const { data: location } = await owner.admin
    .from('location')
    .insert({
      account_id: owner.accountId,
      city: `Closed ${crypto.randomUUID()}`,
      region: 'ZZ',
    })
    .select('id')
    .single()
    .throwOnError();
  const dealId = await seedDeal(owner.admin, owner.accountId, owner.userId, {
    description: 'Won deal in the pools',
    industry_id: industryRow.id,
    location_id: location.id,
    stage: 'integration',
    asking_price: 1_400_000,
    revenue_ttm: 820_000,
    sde_ttm: 300_000,
  });
  await appendDealEvent(owner.admin, {
    dealId,
    aggregateType: 'deal_milestone',
    aggregateId: crypto.randomUUID(),
    eventType: 'deal_milestone.set',
    payload: { kind: 'closing', target_on: null, actual_on: closedOn },
  });
  await resolveDeal(dealId, 'won');
  await optIn(owner);
  return { dealId, industry };
}

async function moveDeal(dealId: string, accountId: string) {
  await runSql(
    `with f as (insert into public.firm (account_id, name) values ($2, 'Moved firm') returning id)
     update public.deal set account_id = $2, firm_id = f.id from f where deal.id = $1`,
    [dealId, accountId],
  );
}

async function runSql(text: string, values: unknown[]) {
  const client = new pg.Client({ connectionString: DB_URL });
  await client.connect();
  try {
    await client.query(text, values);
  } finally {
    await client.end();
  }
}

async function deleteAndReturnPoolRows(
  poolTable: 'activity_pool' | 'comp_pool',
  industry: string,
) {
  const { data } = await account.admin
    .from(poolTable)
    .delete()
    .eq('industry_short', industry)
    .select('pseudonym')
    .throwOnError();
  return data;
}

describe('pool writes when the team delete commits mid-run (integration)', () => {
  async function runWhileTeamDeleteCommits(
    owner: IntegrationAccount,
    ensureKeyRpc: string,
    work: () => Promise<void>,
  ) {
    try {
      await withHeldTransaction({
        connectionString: DB_URL,
        hold: {
          text: 'delete from public.accounts where id = $1',
          values: [owner.accountId],
        },
        waiterQueryContains: ensureKeyRpc,
        work,
      });
    } finally {
      await owner.cleanup();
    }
  }

  it('recordDealActivity logs the skip and writes no activity_pool row once the team is gone', async () => {
    const owner = await provisionAccount();
    const { dealId, industry } = await seedClosedDeal(owner);
    const info = vi.spyOn(console, 'info');

    await runWhileTeamDeleteCommits(owner, 'ensure_activity_pool_key', () =>
      recordDealActivity({ dealId, dealSeq: 1 }),
    );

    expect(info).toHaveBeenCalledWith(
      `[recordDealActivity] skipping relay event; deal ${dealId} or its team is gone`,
    );
    info.mockRestore();
    expect(await deleteAndReturnPoolRows('activity_pool', industry)).toEqual(
      [],
    );
  });

  it('anonymizeClose logs the skip and writes no comp_pool row once the team is gone', async () => {
    const owner = await provisionAccount();
    const { dealId, industry } = await seedClosedDeal(owner);
    const info = vi.spyOn(console, 'info');

    await runWhileTeamDeleteCommits(owner, 'ensure_comp_pool_key', () =>
      anonymizeClose({ dealId, dealSeq: 1 }),
    );

    expect(info).toHaveBeenCalledWith(
      `[anonymizeClose] skipping relay event; deal ${dealId} or its team is gone`,
    );
    info.mockRestore();
    expect(await deleteAndReturnPoolRows('comp_pool', industry)).toEqual([]);
  });
});

describe('overlapping runs of one pool event (integration)', () => {
  async function releaseOnceBothRunsWait(
    queryContains: string,
    releasingWaiterQuery: pg.QueryConfig,
  ) {
    const client = new pg.Client({ connectionString: DB_URL });
    await client.connect();
    try {
      await vi.waitFor(
        async () => {
          const { rows } = await client.query(
            "select 1 from pg_stat_activity where pid <> pg_backend_pid() and wait_event_type = 'Lock' and strpos(query, $1) > 0",
            [queryContains],
          );
          expect(rows).toHaveLength(2);
        },
        { timeout: 9_000, interval: 50 },
      );
      await client.query(releasingWaiterQuery);
    } finally {
      await client.end();
    }
  }

  function overlapAtKeyInsert(ensureKeyRpc: string, work: () => Promise<void>) {
    return withHeldTransaction({
      connectionString: DB_URL,
      hold: {
        text: 'select 1 from public.accounts where id = $1 for update',
        values: [account.accountId],
      },
      waiterQueryContains: 'both runs wait to insert a key',
      work: () =>
        Promise.all([
          work(),
          work(),
          releaseOnceBothRunsWait(ensureKeyRpc, {
            text: 'select 1 from public.accounts where id = $1 for key share /* both runs wait to insert a key */',
            values: [account.accountId],
          }),
        ]),
    });
  }

  function overlapAtKeyInsertAndPoolWrite(
    poolTable: 'activity_pool' | 'comp_pool',
    work: () => Promise<void>,
  ) {
    return withHeldTransaction({
      connectionString: DB_URL,
      hold: { text: `lock table public.${poolTable} in exclusive mode` },
      waiterQueryContains: 'both runs wait to write a pool row',
      work: () =>
        Promise.all([
          overlapAtKeyInsert(`ensure_${poolTable}_key`, work),
          releaseOnceBothRunsWait(`write_${poolTable}_row`, {
            text: `delete from public.${poolTable} where false /* both runs wait to write a pool row */`,
          }),
        ]),
    });
  }

  it.each(workers)(
    '$name leaves one key and one $poolTable row',
    async ({ run, poolTable }) => {
      const { dealId, industry } = await seedClosedDeal(account);

      await overlapAtKeyInsertAndPoolWrite(poolTable, () =>
        run({ dealId, dealSeq: 1 }),
      );

      const { data: keys } = await account.admin
        .from(`${poolTable}_key`)
        .select('pseudonym')
        .eq('deal_id', dealId)
        .throwOnError();
      const rows = await deleteAndReturnPoolRows(poolTable, industry);
      expect(keys).toHaveLength(1);
      expect(rows).toEqual([{ pseudonym: keys![0]!.pseudonym }]);
    },
  );
});

describe('pool writes when the deal moves, changes or is deleted, or its team is deleted (integration)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function pauseRun(
    point: 'after reading the deal' | 'before its first write',
    work: () => Promise<void>,
  ) {
    const realFetch = fetch;
    const reached = Promise.withResolvers<void>();
    const resumed = Promise.withResolvers<void>();
    let paused = false;
    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
      const atPoint =
        point === 'after reading the deal'
          ? new URL(input).pathname === '/rest/v1/deal'
          : (init?.method ?? 'GET') !== 'GET';
      if (paused || !atPoint) {
        return realFetch(input, init);
      }
      paused = true;
      const dealRead =
        point === 'after reading the deal'
          ? await realFetch(input, init)
          : undefined;
      reached.resolve();
      await resumed.promise;
      return dealRead ?? realFetch(input, init);
    });
    const run = work();
    await reached.promise;
    return () => {
      resumed.resolve();
      return run;
    };
  }

  it.each(workers)(
    '$name leaves the row a newer run wrote and logs the skip',
    async ({ name, run, poolTable, priceColumn }) => {
      const { dealId, industry } = await seedClosedDeal(account);
      await run({ dealId, dealSeq: 1 });
      const info = vi.spyOn(console, 'info');
      const finishPausedRun = await pauseRun('after reading the deal', () =>
        run({ dealId, dealSeq: 1 }),
      );
      await appendDealEvent(account.admin, {
        dealId,
        aggregateType: 'deal',
        aggregateId: dealId,
        eventType: 'deal.updated',
        payload: { asking_price: 1_900_000 },
      });
      await run({ dealId, dealSeq: 1 });

      await finishPausedRun();

      const { data: rows } = await account.admin
        .from(poolTable)
        .select(priceColumn)
        .eq('industry_short', industry)
        .throwOnError();
      await deleteAndReturnPoolRows(poolTable, industry);
      expect(rows).toEqual([{ [priceColumn]: 1_900_000 }]);
      expect(info).toHaveBeenCalledWith(
        `[${name}] skipping stale write; a newer run already wrote deal ${dealId}`,
      );
    },
  );

  it.each(workers)(
    '$name writes no row and logs the skip when its team is deleted',
    async ({ name, run, poolTable }) => {
      const owner = await provisionAccount();
      const { dealId, industry } = await seedClosedDeal(owner);
      await run({ dealId, dealSeq: 1 });
      await deleteAndReturnPoolRows(poolTable, industry);
      const info = vi.spyOn(console, 'info');
      const finishPausedRun = await pauseRun('before its first write', () =>
        run({ dealId, dealSeq: 1 }),
      );
      await owner.admin
        .from('accounts')
        .delete()
        .eq('id', owner.accountId)
        .throwOnError();

      await finishPausedRun();
      await owner.cleanup();

      expect(await deleteAndReturnPoolRows(poolTable, industry)).toEqual([]);
      expect(info).toHaveBeenCalledWith(
        `[${name}] skipping pool write; deal ${dealId} or its team is gone`,
      );
    },
  );

  it.each(workers)(
    '$name writes no row and logs the skip when its deal is deleted',
    async ({ name, run, poolTable }) => {
      const { dealId, industry } = await seedClosedDeal(account);
      await run({ dealId, dealSeq: 1 });
      const [written] = await deleteAndReturnPoolRows(poolTable, industry);
      const info = vi.spyOn(console, 'info');
      const finishPausedRun = await pauseRun('before its first write', () =>
        run({ dealId, dealSeq: 1 }),
      );
      await runSql('delete from public.deal where id = $1', [dealId]);

      await finishPausedRun();

      expect(await deleteAndReturnPoolRows(poolTable, industry)).toEqual([]);
      const { data: keys } = await account.admin
        .from(`${poolTable}_key`)
        .select('deal_id')
        .eq('pseudonym', written!.pseudonym)
        .throwOnError();
      expect(keys).toEqual([{ deal_id: null }]);
      expect(info).toHaveBeenCalledWith(
        `[${name}] skipping pool write; deal ${dealId} or its team is gone`,
      );
    },
  );

  it.each(workers)(
    '$name writes no row and logs the skip when its deal moved to another team',
    async ({ name, run, poolTable }) => {
      const { dealId, industry } = await seedClosedDeal(account);
      await run({ dealId, dealSeq: 1 });
      await deleteAndReturnPoolRows(poolTable, industry);
      const other = await provisionAccount();
      await optIn(other);
      await moveDeal(dealId, other.accountId);
      const info = vi.spyOn(console, 'info');

      await run({ dealId, dealSeq: 1 });

      expect(await deleteAndReturnPoolRows(poolTable, industry)).toEqual([]);
      expect(info).toHaveBeenCalledWith(
        `[${name}] skipping pool write; deal ${dealId} moved to another team`,
      );
      await other.cleanup();
    },
  );

  it.each(workers)(
    '$name keys a moved deal with no key yet under its new team',
    async ({ run, poolTable }) => {
      const { dealId, industry } = await seedClosedDeal(account);
      const other = await provisionAccount();
      await optIn(other);
      await moveDeal(dealId, other.accountId);

      await run({ dealId, dealSeq: 1 });

      const { data: keys } = await account.admin
        .from(`${poolTable}_key`)
        .select('account_id')
        .eq('deal_id', dealId)
        .throwOnError();
      const rows = await deleteAndReturnPoolRows(poolTable, industry);
      await other.cleanup();
      expect(keys).toEqual([{ account_id: other.accountId }]);
      expect(rows).toHaveLength(1);
    },
  );

  it('anonymizeClose skips a moved deal with no key yet when only its old team opted in', async () => {
    const { dealId, industry } = await seedClosedDeal(account);
    const other = await provisionAccount();
    await moveDeal(dealId, other.accountId);
    const info = vi.spyOn(console, 'info');

    await anonymizeClose({ dealId, dealSeq: 1 });

    const { data: keys } = await account.admin
      .from('comp_pool_key')
      .select('pseudonym')
      .eq('deal_id', dealId)
      .throwOnError();
    const rows = await deleteAndReturnPoolRows('comp_pool', industry);
    await other.cleanup();
    expect(keys).toEqual([]);
    expect(rows).toEqual([]);
    expect(info).toHaveBeenCalledWith(
      `[anonymizeClose] skipping relay event; the team of deal ${dealId} has not opted in`,
    );
  });

  it.each(workers)(
    'a team delete waits for a $poolTable write in flight',
    async ({ run, poolTable, emptyRow }) => {
      const owner = await provisionAccount();
      const { dealId, industry } = await seedClosedDeal(owner);
      await run({ dealId, dealSeq: 1 });
      const [written] = await deleteAndReturnPoolRows(poolTable, industry);

      await withHeldTransaction({
        connectionString: DB_URL,
        hold: {
          text: `select public.write_${poolTable}_row($1, $2, $3, $4)`,
          values: [
            written!.pseudonym,
            dealId,
            1_000,
            { ...emptyRow, industry_short: industry },
          ],
        },
        waiterQueryContains: '"accounts"',
        work: async () => {
          await owner.admin
            .from('accounts')
            .delete()
            .eq('id', owner.accountId)
            .throwOnError();
        },
      });
      await owner.cleanup();

      expect(await deleteAndReturnPoolRows(poolTable, industry)).toEqual([
        written,
      ]);
    },
  );
});

describe('pool workers when a request fails (integration)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubResponse(
    method: 'GET' | 'POST',
    path: string,
    response: () => Response,
  ) {
    const realFetch = fetch;
    vi.stubGlobal('fetch', (input: string | URL, init?: RequestInit) =>
      (init?.method ?? 'GET') === method &&
      new URL(input).pathname === `/rest/v1/${path}`
        ? Promise.resolve(response())
        : realFetch(input, init),
    );
  }

  function refuse(method: 'GET' | 'POST', path: string) {
    stubResponse(method, path, () =>
      Response.json(
        { code: '42501', message: `permission denied for ${path}` },
        { status: 403 },
      ),
    );
  }

  const reads = ['deal_event', 'deal_profile', 'location', 'industry'];

  it.each(
    workers.flatMap((worker) =>
      [
        ...reads,
        `${worker.poolTable}_key`,
        ...(worker.poolTable === 'comp_pool' ? ['comp_pool_optin'] : []),
      ].map((table) => ({ ...worker, table })),
    ),
  )(
    '$name rejects and mints no key when reading $table fails',
    async ({ run, poolTable, table }) => {
      const { dealId } = await seedClosedDeal(account);
      refuse('GET', table);

      await expect(run({ dealId, dealSeq: 1 })).rejects.toThrow(
        `permission denied for ${table}`,
      );

      vi.unstubAllGlobals();
      const { data: keys } = await account.admin
        .from(`${poolTable}_key`)
        .select('pseudonym')
        .eq('deal_id', dealId)
        .throwOnError();
      expect(keys).toEqual([]);
    },
  );

  it.each(
    workers.flatMap((worker) =>
      [
        `rpc/ensure_${worker.poolTable}_key`,
        `rpc/write_${worker.poolTable}_row`,
      ].map((path) => ({ ...worker, path })),
    ),
  )('$name rejects when $path fails', async ({ run, path }) => {
    const { dealId } = await seedClosedDeal(account);
    refuse('POST', path);

    await expect(run({ dealId, dealSeq: 1 })).rejects.toThrow(
      `permission denied for ${path}`,
    );
  });

  it.each(workers)(
    '$name rejects an unexpected write result',
    async ({ name, run, poolTable }) => {
      const { dealId } = await seedClosedDeal(account);
      stubResponse('POST', `rpc/write_${poolTable}_row`, () =>
        Response.json('surprise'),
      );

      await expect(run({ dealId, dealSeq: 1 })).rejects.toThrow(
        `[${name}] unexpected pool write result: surprise`,
      );
    },
  );
});

describe('anonymizeClose when the deal is not won (integration)', () => {
  it('writes no comp and logs the skip', async () => {
    const { dealId, industry } = await seedClosedDeal(account);
    await resolveDeal(dealId, 'lost');
    const info = vi.spyOn(console, 'info');

    await anonymizeClose({ dealId, dealSeq: 1 });

    const { data: keys } = await account.admin
      .from('comp_pool_key')
      .select('pseudonym')
      .eq('deal_id', dealId)
      .throwOnError();
    expect(keys).toEqual([]);
    expect(await deleteAndReturnPoolRows('comp_pool', industry)).toEqual([]);
    expect(info).toHaveBeenCalledWith(
      `[anonymizeClose] skipping relay event; deal ${dealId} is not won`,
    );
    info.mockRestore();
  });
});

describe('every pool field (integration)', () => {
  it('recordDealActivity writes every activity_pool field, with naics3 left blank', async () => {
    const { dealId, industry } = await seedClosedDeal(account);
    await seedOffer(dealId, [1_250_000], 'offer.accepted');
    await appendDealEvent(account.admin, {
      dealId,
      aggregateType: 'deal',
      aggregateId: dealId,
      eventType: 'deal.stage_changed',
      payload: { stage: 'integration', outcome_reason: 'price too high' },
    });
    await resolveDeal(dealId, 'lost', 'deal_did_not_close');

    await recordDealActivity({ dealId, dealSeq: 1 });

    const { data: rows } = await account.admin
      .from('activity_pool')
      .select(Object.keys(activityWorker.emptyRow).join(', '))
      .eq('industry_short', industry)
      .throwOnError();
    await deleteAndReturnPoolRows('activity_pool', industry);
    expect(rows).toEqual([
      {
        region: 'ZZ',
        naics3: null,
        industry_short: industry,
        created_quarter: `${today.slice(0, 4)}-Q${Math.ceil(Number(today.slice(5, 7)) / 3)}`,
        confidence: 'verified',
        asking_price_banded: 1_400_000,
        loi_price_banded: 1_250_000,
        furthest_stage: 'integration',
        outcome: 'lost',
        outcome_reason: 'deal_did_not_close',
        loss_reason: 'price too high',
      },
    ]);
  });

  it('anonymizeClose writes every comp_pool field, with naics3 left blank', async () => {
    const { dealId, industry } = await seedClosedDeal(account);
    await seedOffer(dealId, [1_200_000], 'offer.accepted');

    await anonymizeClose({ dealId, dealSeq: 1 });

    const { data: rows } = await account.admin
      .from('comp_pool')
      .select(Object.keys(compWorker.emptyRow).join(', '))
      .eq('industry_short', industry)
      .throwOnError();
    await deleteAndReturnPoolRows('comp_pool', industry);
    expect(rows).toEqual([
      {
        region: 'ZZ',
        naics3: null,
        industry_short: industry,
        close_quarter: '2025-Q1',
        sale_price_banded: 1_200_000,
        revenue_banded: 820_000,
        sde_banded: 300_000,
        sde_multiple: 4,
        outcome: 'won',
      },
    ]);
  });
});

describe('anonymizeClose with an unusual won close (integration)', () => {
  it('stores no price multiple when the earnings round to zero', async () => {
    const { dealId, industry } = await seedClosedDeal(account);
    await appendDealEvent(account.admin, {
      dealId,
      aggregateType: 'deal',
      aggregateId: dealId,
      eventType: 'deal.updated',
      payload: { sde_ttm: 4_000 },
    });

    await anonymizeClose({ dealId, dealSeq: 1 });

    const { data: rows } = await account.admin
      .from('comp_pool')
      .select('sde_banded, sde_multiple')
      .eq('industry_short', industry)
      .throwOnError();
    await deleteAndReturnPoolRows('comp_pool', industry);
    expect(rows).toEqual([{ sde_banded: 0, sde_multiple: null }]);
  });

  it('writes a recent won close whose reason is lost_to_other_buyer', async () => {
    const { dealId, industry } = await seedClosedDeal(account, today);
    await appendDealEvent(account.admin, {
      dealId,
      aggregateType: 'deal',
      aggregateId: dealId,
      eventType: 'deal.stage_changed',
      payload: { stage: 'integration', outcome_reason: 'lost_to_other_buyer' },
    });

    await anonymizeClose({ dealId, dealSeq: 1 });

    expect(await deleteAndReturnPoolRows('comp_pool', industry)).toHaveLength(
      1,
    );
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
