import {
  anonymizeCloseComp,
  generatePseudonym,
  poolFingerprint,
  type ClosePoolRecord,
} from '@odb/comps';
import { getSupabaseServerAdminClient } from '@odb/supabase/admin';

export interface AnonymizeCloseInput {
  dealId: string;
  dealSeq: number;
}

async function loadSalePrice(
  client: ReturnType<typeof getSupabaseServerAdminClient>,
  dealId: string,
): Promise<number | null> {
  const { data: accepted } = await client
    .from('offer')
    .select('current_version_id')
    .eq('deal_id', dealId)
    .eq('status', 'accepted')
    .maybeSingle()
    .throwOnError();
  if (accepted === null) {
    return null;
  }

  const { data: version } = await client
    .from('offer_version')
    .select('purchase_price')
    .eq('id', accepted.current_version_id!)
    .single()
    .throwOnError();

  return version.purchase_price;
}

export async function anonymizeClose(
  input: AnonymizeCloseInput,
): Promise<void> {
  const client = getSupabaseServerAdminClient();

  const { data: latestEvent } = await client
    .from('deal_event')
    .select('deal_seq')
    .eq('deal_id', input.dealId)
    .order('deal_seq', { ascending: false })
    .limit(1)
    .maybeSingle()
    .throwOnError();

  const { data: deal, error } = await client
    .from('deal')
    .select(
      'account_id, close_date, revenue_ttm, sde_ttm, asking_price, resolution, created_at',
    )
    .eq('id', input.dealId)
    .maybeSingle();

  if (error) {
    throw error;
  }

  if (deal === null) {
    console.info(
      `[anonymizeClose] skipping relay event; deal ${input.dealId} no longer exists`,
    );
    return;
  }

  if (deal.resolution !== 'won') {
    console.info(
      `[anonymizeClose] skipping relay event; deal ${input.dealId} is not won`,
    );
    return;
  }

  const { data: optin } = await client
    .from('comp_pool_optin')
    .select('opted_in')
    .eq('account_id', deal.account_id)
    .maybeSingle()
    .throwOnError();

  if (!optin?.opted_in) {
    console.info(
      `[anonymizeClose] skipping relay event; the team of deal ${input.dealId} has not opted in`,
    );
    return;
  }

  const salePrice =
    (await loadSalePrice(client, input.dealId)) ?? deal.asking_price;
  if (
    salePrice === null ||
    deal.revenue_ttm === null ||
    deal.sde_ttm === null
  ) {
    return;
  }

  const { data: profile } = await client
    .from('deal_profile')
    .select('industry_id, location_id')
    .eq('deal_id', input.dealId)
    .maybeSingle()
    .throwOnError();

  let region: string | null = null;
  if (profile?.location_id) {
    const { data: location } = await client
      .from('location')
      .select('region')
      .eq('id', profile.location_id)
      .maybeSingle()
      .throwOnError();
    region = location?.region ?? null;
  }

  let industryShort: string | null = null;
  if (profile?.industry_id) {
    const { data: industry } = await client
      .from('industry')
      .select('name')
      .eq('id', profile.industry_id)
      .maybeSingle()
      .throwOnError();
    industryShort = industry?.name ?? null;
  }

  const record: ClosePoolRecord = {
    region,
    naics: null,
    industryShort,
    closeDate:
      deal.close_date ??
      (deal.created_at ?? new Date().toISOString()).slice(0, 10),
    salePrice,
    revenue: deal.revenue_ttm,
    sde: deal.sde_ttm,
    outcome: deal.resolution,
  };

  const anon = anonymizeCloseComp(record);

  const { data: existingKey } = await client
    .from('comp_pool_key')
    .select('pseudonym')
    .eq('deal_id', input.dealId)
    .maybeSingle()
    .throwOnError();

  let pseudonym: string;
  if (existingKey) {
    pseudonym = existingKey.pseudonym;
  } else {
    const { data: sequence } = await client
      .rpc('next_pool_pseudonym_number')
      .throwOnError();
    const minted = generatePseudonym({
      state: anon.region ?? 'US',
      industryShortName: anon.industryShort ?? 'Business',
      sequence,
    });
    const { data: keyPseudonym } = await client
      .rpc('ensure_comp_pool_key', {
        p_pseudonym: minted,
        p_deal_id: input.dealId,
        p_account_id: deal.account_id,
        p_fingerprint: poolFingerprint({
          region: anon.region,
          naics: anon.naics3,
          quarter: anon.closeQuarter,
        }),
      })
      .throwOnError();
    if (keyPseudonym === null) {
      console.info(
        `[anonymizeClose] skipping relay event; deal ${input.dealId} or its team is gone`,
      );
      return;
    }
    pseudonym = keyPseudonym;
  }

  const row = {
    region: anon.region,
    naics3: anon.naics3,
    industry_short: anon.industryShort,
    close_quarter: anon.closeQuarter,
    sale_price_banded: anon.salePriceBanded,
    revenue_banded: anon.revenueBanded,
    sde_banded: anon.sdeBanded,
    sde_multiple: anon.sdeMultiple,
    outcome: anon.outcome,
  };

  const { data: writeResult } = await client
    .rpc('write_comp_pool_row', {
      p_pseudonym: pseudonym,
      p_deal_id: input.dealId,
      p_through_seq: latestEvent!.deal_seq,
      p_row: row,
    })
    .throwOnError();
  if (writeResult === 'stale') {
    console.info(
      `[anonymizeClose] skipping stale write; a newer run already wrote deal ${input.dealId}`,
    );
  } else if (writeResult === 'gone') {
    console.info(
      `[anonymizeClose] skipping pool write; deal ${input.dealId} or its team is gone`,
    );
  } else if (writeResult === 'moved') {
    console.info(
      `[anonymizeClose] skipping pool write; deal ${input.dealId} moved to another team`,
    );
  } else if (writeResult !== 'written') {
    throw new Error(
      `[anonymizeClose] unexpected pool write result: ${writeResult}`,
    );
  }
}
