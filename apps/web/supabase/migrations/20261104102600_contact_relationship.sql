create table public.contact_relationship (
  contact_id uuid primary key references public.contact (id) on delete cascade,
  account_id uuid not null references public.accounts (id) on delete cascade,
  owner_user_id uuid not null references auth.users,
  follow_up_on date,
  is_broker boolean not null default false,
  keep_in_touch boolean
);

alter table public.contact_relationship enable row level security;

revoke all on public.contact_relationship from anon, authenticated, service_role;
grant select on public.contact_relationship to authenticated;
grant update (owner_user_id, follow_up_on, is_broker, keep_in_touch) on public.contact_relationship to authenticated;

create policy contact_relationship_read on public.contact_relationship
  for select to authenticated
  using (public.has_permission((select auth.uid()), account_id, 'deals.work'));

create policy contact_relationship_update on public.contact_relationship
  for update to authenticated
  using (public.has_permission((select auth.uid()), account_id, 'deals.manage'));

create trigger refuse_write_when_team_locked
  before update on public.contact_relationship
  for each row when (pg_trigger_depth() = 0)
  execute function odb.refuse_write_when_team_locked('members', 'account_id');

create trigger same_team_contact_id
  before insert or update on public.contact_relationship
  for each row execute function odb.refuse_cross_team_link('account_id', '', 'contact_id', 'contact');

create trigger refuse_personal_account_row
  before insert or update of account_id on public.contact_relationship
  for each row execute function odb.refuse_personal_account_row();

create or replace function odb.create_contact_relationship()
  returns trigger
  language plpgsql security definer
  set search_path = '' as $$
begin
  insert into public.contact_relationship (contact_id, account_id, owner_user_id)
  select new.id, new.account_id, coalesce(auth.uid(), a.primary_owner_user_id)
  from public.accounts a
  where a.id = new.account_id;
  return new;
end;
$$;

create trigger create_contact_relationship
  after insert on public.contact
  for each row execute function odb.create_contact_relationship();

insert into public.contact_relationship (contact_id, account_id, owner_user_id)
select c.id, c.account_id, a.primary_owner_user_id
from public.contact c
join public.accounts a on a.id = c.account_id;
