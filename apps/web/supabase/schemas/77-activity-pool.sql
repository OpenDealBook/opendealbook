-- The anonymized activity pool: one platform-owned row per deal from creation,
-- capturing how far it went and how it ended, pseudonymised and banded upstream.
-- Like comp_pool, tenants read only activity_pool_public, which coarsens to the
-- bucket and hides any bucket below the admin-set minimum. activity_pool_key is
-- platform-admin-only and never enters a view or export.

create table if not exists public.activity_pool (
  id uuid primary key default gen_random_uuid(),
  pseudonym text not null,
  region text,
  naics3 text,
  industry_short text,
  created_quarter text,
  confidence public.activity_confidence,
  asking_price_banded numeric,
  loi_price_banded numeric,
  furthest_stage text,
  outcome text,
  outcome_reason text,
  loss_reason text,
  created_at timestamptz not null default now(),
  unique (pseudonym)
);

alter table public.activity_pool enable row level security;

create index ix_activity_pool_bucket on public.activity_pool (region, naics3, industry_short, created_quarter);

revoke all on public.activity_pool from authenticated, service_role;
grant select, insert, update, delete on public.activity_pool to service_role;

create table if not exists public.activity_pool_key (
  id uuid primary key default gen_random_uuid(),
  pseudonym text not null,
  deal_id uuid references public.deal (id) on delete set null,
  account_id uuid references public.accounts (id) on delete cascade,
  fingerprint text not null,
  created_at timestamptz not null default now(),
  -- The deal_seq the pool row was last written through. 0 does not mean no row:
  -- rows from before this column, and from old workers, leave it at 0.
  written_through_seq bigint not null default 0,
  unique (pseudonym)
);

alter table public.activity_pool_key enable row level security;

create index ix_activity_pool_key_fingerprint on public.activity_pool_key (fingerprint);
-- One key per deal for its whole life; a key released by a deal delete has no deal.
create unique index ux_activity_pool_key_deal on public.activity_pool_key (deal_id) where deal_id is not null;

-- Platform-admin-only, reached through the service role; no tenant privilege.
revoke all on public.activity_pool_key from authenticated, service_role;
grant select, insert, update, delete on public.activity_pool_key to service_role;

-- Takes the team lock before the deal, matching a team delete's lock order.
create or replace function public.insert_activity_pool_key(
  p_pseudonym text,
  p_deal_id uuid,
  p_account_id uuid,
  p_fingerprint text
)
  returns boolean
  language sql set search_path = '' as $$
  with team as (
    select id from public.accounts where id = p_account_id for key share
  ), inserted as (
    insert into public.activity_pool_key (pseudonym, deal_id, account_id, fingerprint)
    select p_pseudonym, p_deal_id, team.id, p_fingerprint from team
    returning 1
  )
  select exists (select 1 from inserted);
$$;

revoke all on function public.insert_activity_pool_key(text, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.insert_activity_pool_key(text, uuid, uuid, text) to service_role;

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

-- The k-anonymity read surface over the activity pool.
create view public.activity_pool_public as
  select
    region, naics3, industry_short, created_quarter, outcome,
    count(*) as n,
    percentile_cont(0.5) within group (order by asking_price_banded) as median_asking_price,
    percentile_cont(0.5) within group (order by loi_price_banded) as median_loi_price
  from public.activity_pool
  group by region, naics3, industry_short, created_quarter, outcome
  having count(*) >= (select c.comp_pool_min_bucket from public.config c limit 1);

grant select on public.activity_pool_public to authenticated, service_role;
