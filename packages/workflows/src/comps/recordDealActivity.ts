import {
  anonymizeDealActivity,
  generatePseudonym,
  poolFingerprint,
  type ActivityConfidence,
  type DealActivityRecord,
} from '@odb/comps';
import { getSupabaseServerAdminClient } from '@odb/supabase/admin';

export interface RecordDealActivityInput {
  dealId: string;
  dealSeq: number;
}

function deriveConfidence(
  resolution: string | null,
  loiPrice: number | null,
): ActivityConfidence {
  if (resolution !== null) {
    return 'verified';
  }
  if (loiPrice !== null) {
    return 'screened';
  }
  return 'listed';
}

async function loadLoiPrice(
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

export async function recordDealActivity(
  input: RecordDealActivityInput,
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
      'account_id, stage, asking_price, resolution, resolution_reason, outcome_reason, created_at',
    )
    .eq('id', input.dealId)
    .maybeSingle();

  if (error) {
    throw error;
  }

  if (deal === null) {
    console.info(
      `[recordDealActivity] skipping relay event; deal ${input.dealId} no longer exists`,
    );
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

  const loiPrice = await loadLoiPrice(client, input.dealId);

  const record: DealActivityRecord = {
    region,
    naics: null,
    industryShort,
    createdAt: deal.created_at ?? new Date().toISOString(),
    confidence: deriveConfidence(deal.resolution, loiPrice),
    askingPrice: deal.asking_price,
    loiPrice,
    furthestStage: deal.stage,
    outcome: deal.resolution,
    outcomeReason: deal.resolution_reason ?? deal.outcome_reason,
    lossReason:
      deal.resolution === 'lost'
        ? (deal.outcome_reason ?? deal.resolution_reason)
        : null,
  };

  const anon = anonymizeDealActivity(record);

  const { data: existingKey } = await client
    .from('activity_pool_key')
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
      .rpc('ensure_activity_pool_key', {
        p_pseudonym: minted,
        p_deal_id: input.dealId,
        p_account_id: deal.account_id,
        p_fingerprint: poolFingerprint({
          region: anon.region,
          naics: anon.naics3,
          quarter: anon.createdQuarter,
        }),
      })
      .throwOnError();
    if (keyPseudonym === null) {
      console.info(
        `[recordDealActivity] skipping relay event; deal ${input.dealId} or its team is gone`,
      );
      return;
    }
    pseudonym = keyPseudonym;
  }

  const row = {
    region: anon.region,
    naics3: anon.naics3,
    industry_short: anon.industryShort,
    created_quarter: anon.createdQuarter,
    confidence: anon.confidence,
    asking_price_banded: anon.askingPriceBanded,
    loi_price_banded: anon.loiPriceBanded,
    furthest_stage: anon.furthestStage,
    outcome: anon.outcome,
    outcome_reason: anon.outcomeReason,
    loss_reason: anon.lossReason,
  };

  const { data: writeResult } = await client
    .rpc('write_activity_pool_row', {
      p_pseudonym: pseudonym,
      p_deal_id: input.dealId,
      p_through_seq: latestEvent!.deal_seq,
      p_row: row,
    })
    .throwOnError();
  if (writeResult === 'stale') {
    console.info(
      `[recordDealActivity] skipping stale write; a newer run already wrote deal ${input.dealId}`,
    );
  } else if (writeResult === 'gone') {
    console.info(
      `[recordDealActivity] skipping pool write; deal ${input.dealId} or its team is gone`,
    );
  } else if (writeResult === 'moved') {
    console.info(
      `[recordDealActivity] skipping pool write; deal ${input.dealId} moved to another team`,
    );
  } else if (writeResult !== 'written') {
    throw new Error(
      `[recordDealActivity] unexpected pool write result: ${writeResult}`,
    );
  }
}
