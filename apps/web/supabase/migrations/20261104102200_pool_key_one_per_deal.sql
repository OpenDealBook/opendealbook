set local lock_timeout = '10s';

-- Comp keys lock before activity keys, the order a team or deal delete reaches them.
lock table public.comp_pool_key, public.activity_pool_key, public.comp_pool, public.activity_pool in share row exclusive mode;

-- Each duplicate key normally came with a new pool row built from the deal as it
-- was then. The oldest key stays because a deal keeps its first pseudonym for
-- life; the newest row stays because it normally holds the deal's latest values.
with winner as (
  select distinct on (deal_id) deal_id, pseudonym
  from public.activity_pool_key
  where deal_id is not null
  order by deal_id, created_at, id
), repointed as (
  update public.activity_pool p
  set pseudonym = w.pseudonym
  from public.activity_pool_key k
  join winner w using (deal_id)
  where p.pseudonym = k.pseudonym and k.pseudonym <> w.pseudonym
)
delete from public.activity_pool_key k
using winner w
where k.deal_id = w.deal_id and k.pseudonym <> w.pseudonym;

delete from public.activity_pool p
using public.activity_pool newer
where newer.pseudonym = p.pseudonym and (newer.created_at, newer.id) > (p.created_at, p.id);

create unique index ux_activity_pool_key_deal on public.activity_pool_key (deal_id) where deal_id is not null;
alter table public.activity_pool add constraint activity_pool_pseudonym_key unique (pseudonym);

with winner as (
  select distinct on (deal_id) deal_id, pseudonym
  from public.comp_pool_key
  where deal_id is not null
  order by deal_id, created_at, id
), repointed as (
  update public.comp_pool p
  set pseudonym = w.pseudonym
  from public.comp_pool_key k
  join winner w using (deal_id)
  where p.pseudonym = k.pseudonym and k.pseudonym <> w.pseudonym
)
delete from public.comp_pool_key k
using winner w
where k.deal_id = w.deal_id and k.pseudonym <> w.pseudonym;

delete from public.comp_pool p
using public.comp_pool newer
where newer.pseudonym = p.pseudonym and (newer.created_at, newer.id) > (p.created_at, p.id);

create unique index ux_comp_pool_key_deal on public.comp_pool_key (deal_id) where deal_id is not null;
alter table public.comp_pool add constraint comp_pool_pseudonym_key unique (pseudonym);

-- The deal_seq the pool row was last written through. 0 does not mean no row:
-- rows from before this column, and from old workers, leave it at 0.
alter table public.comp_pool_key add column written_through_seq bigint not null default 0;
alter table public.activity_pool_key add column written_through_seq bigint not null default 0;

-- Takes the team lock before the deal, matching a team delete's lock order.
-- Looking the key up after the insert, rather than updating it on conflict, sees
-- a key another session committed while the insert waited, and leaves a moved
-- deal's key alone, which its same-team trigger would refuse to update.
create or replace function public.ensure_comp_pool_key(
  p_pseudonym text,
  p_deal_id uuid,
  p_account_id uuid,
  p_fingerprint text
)
  returns text
  language plpgsql set search_path = '' as $$
declare
  v_pseudonym text;
begin
  perform 1 from public.accounts where id = p_account_id for key share;
  if not found then
    return null;
  end if;

  insert into public.comp_pool_key (pseudonym, deal_id, account_id, fingerprint)
  values (p_pseudonym, p_deal_id, p_account_id, p_fingerprint)
  on conflict (deal_id) where deal_id is not null do nothing;

  select pseudonym into v_pseudonym from public.comp_pool_key where deal_id = p_deal_id;
  return v_pseudonym;
end;
$$;

revoke all on function public.ensure_comp_pool_key(text, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.ensure_comp_pool_key(text, uuid, uuid, text) to service_role;

-- A key keeps its row after a deal delete but loses its deal_id, so matching both
-- refuses a deleted deal as well as a deleted team. A moved deal's key belongs to
-- its old team, and its same-team trigger would refuse the update. Moving the key
-- forward locks it, so writers take turns and a team delete waits for the pool row.
create or replace function public.write_comp_pool_row(
  p_pseudonym text,
  p_deal_id uuid,
  p_through_seq bigint,
  p_row jsonb
)
  returns text
  language plpgsql set search_path = '' as $$
declare
  v_fields text[] := array[
    'region', 'naics3', 'industry_short', 'close_quarter', 'sale_price_banded', 'revenue_banded',
    'sde_banded', 'sde_multiple', 'outcome'
  ];
  v_result text;
begin
  if p_through_seq is null then
    raise exception 'p_through_seq is null' using errcode = 'null_value_not_allowed';
  end if;

  if (p_row ?& v_fields and p_row - v_fields = '{}') is not true then
    raise exception 'p_row must hold exactly %', v_fields using errcode = 'invalid_parameter_value';
  end if;

  update public.comp_pool_key k
  set written_through_seq = p_through_seq
  from public.deal d
  where k.pseudonym = p_pseudonym and k.deal_id = p_deal_id
    and d.id = k.deal_id and d.account_id = k.account_id
    and k.written_through_seq <= p_through_seq;

  if not found then
    select case when d.account_id is distinct from k.account_id then 'moved' else 'stale' end
    into v_result
    from public.comp_pool_key k
    join public.deal d on d.id = k.deal_id
    where k.pseudonym = p_pseudonym and k.deal_id = p_deal_id;
    return coalesce(v_result, 'gone');
  end if;

  insert into public.comp_pool (
    pseudonym, region, naics3, industry_short, close_quarter, sale_price_banded, revenue_banded,
    sde_banded, sde_multiple, outcome
  )
  select
    p_pseudonym, r.region, r.naics3, r.industry_short, r.close_quarter, r.sale_price_banded,
    r.revenue_banded, r.sde_banded, r.sde_multiple, r.outcome
  from jsonb_populate_record(null::public.comp_pool, p_row) as r
  on conflict (pseudonym) do update set
    region = excluded.region,
    naics3 = excluded.naics3,
    industry_short = excluded.industry_short,
    close_quarter = excluded.close_quarter,
    sale_price_banded = excluded.sale_price_banded,
    revenue_banded = excluded.revenue_banded,
    sde_banded = excluded.sde_banded,
    sde_multiple = excluded.sde_multiple,
    outcome = excluded.outcome;
  return 'written';
end;
$$;

revoke all on function public.write_comp_pool_row(text, uuid, bigint, jsonb) from public, anon, authenticated;
grant execute on function public.write_comp_pool_row(text, uuid, bigint, jsonb) to service_role;

-- Takes the team lock before the deal, matching a team delete's lock order.
-- Looking the key up after the insert, rather than updating it on conflict, sees
-- a key another session committed while the insert waited, and leaves a moved
-- deal's key alone, which its same-team trigger would refuse to update.
create or replace function public.ensure_activity_pool_key(
  p_pseudonym text,
  p_deal_id uuid,
  p_account_id uuid,
  p_fingerprint text
)
  returns text
  language plpgsql set search_path = '' as $$
declare
  v_pseudonym text;
begin
  perform 1 from public.accounts where id = p_account_id for key share;
  if not found then
    return null;
  end if;

  insert into public.activity_pool_key (pseudonym, deal_id, account_id, fingerprint)
  values (p_pseudonym, p_deal_id, p_account_id, p_fingerprint)
  on conflict (deal_id) where deal_id is not null do nothing;

  select pseudonym into v_pseudonym from public.activity_pool_key where deal_id = p_deal_id;
  return v_pseudonym;
end;
$$;

revoke all on function public.ensure_activity_pool_key(text, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.ensure_activity_pool_key(text, uuid, uuid, text) to service_role;

-- A key keeps its row after a deal delete but loses its deal_id, so matching both
-- refuses a deleted deal as well as a deleted team. A moved deal's key belongs to
-- its old team, and its same-team trigger would refuse the update. Moving the key
-- forward locks it, so writers take turns and a team delete waits for the pool row.
create or replace function public.write_activity_pool_row(
  p_pseudonym text,
  p_deal_id uuid,
  p_through_seq bigint,
  p_row jsonb
)
  returns text
  language plpgsql set search_path = '' as $$
declare
  v_fields text[] := array[
    'region', 'naics3', 'industry_short', 'created_quarter', 'confidence', 'asking_price_banded',
    'loi_price_banded', 'furthest_stage', 'outcome', 'outcome_reason', 'loss_reason'
  ];
  v_result text;
begin
  if p_through_seq is null then
    raise exception 'p_through_seq is null' using errcode = 'null_value_not_allowed';
  end if;

  if (p_row ?& v_fields and p_row - v_fields = '{}') is not true then
    raise exception 'p_row must hold exactly %', v_fields using errcode = 'invalid_parameter_value';
  end if;

  update public.activity_pool_key k
  set written_through_seq = p_through_seq
  from public.deal d
  where k.pseudonym = p_pseudonym and k.deal_id = p_deal_id
    and d.id = k.deal_id and d.account_id = k.account_id
    and k.written_through_seq <= p_through_seq;

  if not found then
    select case when d.account_id is distinct from k.account_id then 'moved' else 'stale' end
    into v_result
    from public.activity_pool_key k
    join public.deal d on d.id = k.deal_id
    where k.pseudonym = p_pseudonym and k.deal_id = p_deal_id;
    return coalesce(v_result, 'gone');
  end if;

  insert into public.activity_pool (
    pseudonym, region, naics3, industry_short, created_quarter, confidence, asking_price_banded,
    loi_price_banded, furthest_stage, outcome, outcome_reason, loss_reason
  )
  select
    p_pseudonym, r.region, r.naics3, r.industry_short, r.created_quarter, r.confidence,
    r.asking_price_banded, r.loi_price_banded, r.furthest_stage, r.outcome, r.outcome_reason,
    r.loss_reason
  from jsonb_populate_record(null::public.activity_pool, p_row) as r
  on conflict (pseudonym) do update set
    region = excluded.region,
    naics3 = excluded.naics3,
    industry_short = excluded.industry_short,
    created_quarter = excluded.created_quarter,
    confidence = excluded.confidence,
    asking_price_banded = excluded.asking_price_banded,
    loi_price_banded = excluded.loi_price_banded,
    furthest_stage = excluded.furthest_stage,
    outcome = excluded.outcome,
    outcome_reason = excluded.outcome_reason,
    loss_reason = excluded.loss_reason;
  return 'written';
end;
$$;

revoke all on function public.write_activity_pool_row(text, uuid, bigint, jsonb) from public, anon, authenticated;
grant execute on function public.write_activity_pool_row(text, uuid, bigint, jsonb) to service_role;
