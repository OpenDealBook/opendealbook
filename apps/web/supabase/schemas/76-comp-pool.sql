-- The anonymized closed-deal pool: one platform-owned row per contributed close,
-- already pseudonymised and banded by the anonymize module before it lands here.
-- The base table is never read by tenants; comp_pool_public is the only tenant
-- surface, and it hides any bucket thinner than the admin-set minimum (default
-- from config.comp_pool_min_bucket) and exposes only the coarse dimensions
-- (region, NAICS 3-digit), so a single contributor can never be singled out.
-- comp_pool_key holds the pseudonym-to-deal link and cross-tenant fingerprint and
-- is platform-admin-only: it is never granted to tenants and never enters a view.

create table if not exists public.comp_pool (
  id uuid primary key default gen_random_uuid(),
  pseudonym text not null,
  region text,
  naics3 text,
  industry_short text,
  close_quarter text,
  sale_price_banded numeric,
  revenue_banded numeric,
  sde_banded numeric,
  sde_multiple numeric,
  outcome text,
  created_at timestamptz not null default now(),
  unique (pseudonym)
);

alter table public.comp_pool enable row level security;

create index ix_comp_pool_bucket on public.comp_pool (region, naics3, industry_short, close_quarter);

revoke all on public.comp_pool from authenticated, service_role;
grant select, insert, update, delete on public.comp_pool to service_role;

create table if not exists public.comp_pool_key (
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

alter table public.comp_pool_key enable row level security;

create index ix_comp_pool_key_fingerprint on public.comp_pool_key (fingerprint);
-- One key per deal for its whole life; a key released by a deal delete has no deal.
create unique index ux_comp_pool_key_deal on public.comp_pool_key (deal_id) where deal_id is not null;

-- Never granted to tenants: the pseudonym-to-deal link is platform-admin-only
-- and reached through the service role, so authenticated has no privilege here.
revoke all on public.comp_pool_key from authenticated, service_role;
grant select, insert, update, delete on public.comp_pool_key to service_role;

-- Takes the team lock before the deal, matching a team delete's lock order.
create or replace function public.insert_comp_pool_key(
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
    insert into public.comp_pool_key (pseudonym, deal_id, account_id, fingerprint)
    select p_pseudonym, p_deal_id, team.id, p_fingerprint from team
    returning 1
  )
  select exists (select 1 from inserted);
$$;

revoke all on function public.insert_comp_pool_key(text, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.insert_comp_pool_key(text, uuid, uuid, text) to service_role;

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

create table if not exists public.comp_pool_optin (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts (id) on delete cascade,
  opted_in boolean not null default false,
  opted_in_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  created_by uuid references auth.users,
  updated_by uuid references auth.users,
  unique (account_id)
);

alter table public.comp_pool_optin enable row level security;

revoke all on public.comp_pool_optin from authenticated, service_role;
grant select on public.comp_pool_optin to authenticated;
grant select, insert, update, delete on public.comp_pool_optin to service_role;

create trigger comp_pool_optin_timestamps
  before insert or update on public.comp_pool_optin
  for each row execute function public.set_timestamps();

create policy comp_pool_optin_read on public.comp_pool_optin
  for select to authenticated
  using (public.has_role_on_account(account_id));

-- The k-anonymity read surface. Runs with the owner's rights over the base pool,
-- groups to the coarse bucket, and drops any bucket below the admin-set minimum.
create view public.comp_pool_public as
  select
    region, naics3, industry_short, close_quarter,
    count(*) as n,
    percentile_cont(0.5) within group (order by sde_multiple) as median_sde_multiple,
    percentile_cont(0.5) within group (order by sale_price_banded) as median_sale_price
  from public.comp_pool
  group by region, naics3, industry_short, close_quarter
  having count(*) >= (select c.comp_pool_min_bucket from public.config c limit 1);

grant select on public.comp_pool_public to authenticated, service_role;

-- Pseudonym numbers come from a sequence rather than a row count, so a number
-- freed by a deleted key is never handed out again.
create sequence if not exists public.pool_pseudonym_number;

create or replace function public.next_pool_pseudonym_number()
  returns bigint
  language sql set search_path = '' as $$
  select nextval('public.pool_pseudonym_number');
$$;

revoke all on sequence public.pool_pseudonym_number from public, anon, authenticated;
grant usage on sequence public.pool_pseudonym_number to service_role;
revoke all on function public.next_pool_pseudonym_number() from public, anon, authenticated;
grant execute on function public.next_pool_pseudonym_number() to service_role;
