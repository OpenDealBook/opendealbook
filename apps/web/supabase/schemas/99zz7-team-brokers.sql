-- A team's brokers: contacts flagged broker, or holding the broker role on any
-- deal. Runs as the caller, so only those who may read contact_relationship
-- get any rows.

create or replace function public.team_brokers(account_id uuid)
  returns table (id uuid, name varchar, email varchar, phone text, company text)
  language sql stable
  set search_path = '' as $$
  select c.id, c.name, c.email, c.phone, c.company
  from public.contact c
  join public.contact_relationship r on r.contact_id = c.id
  where c.account_id = team_brokers.account_id
    and (r.is_broker or exists (
      select 1 from public.deal_contact dc
      where dc.contact_id = c.id and dc.role = 'broker'
    ));
$$;

revoke all on function public.team_brokers(uuid) from public, anon, service_role;
grant execute on function public.team_brokers(uuid) to authenticated;
