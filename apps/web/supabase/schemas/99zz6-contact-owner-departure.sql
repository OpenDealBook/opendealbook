-- A contact's owner is a team member who can read profiles: when the owner
-- leaves or loses that access, the contact passes to the team's primary owner.

create or replace function odb.pass_departed_member_contacts_to_primary_owner()
  returns trigger
  language plpgsql security definer
  set search_path = '' as $$
begin
  update public.contact_relationship r
  set owner_user_id = a.primary_owner_user_id
  from public.accounts a
  where a.id = old.account_id
    and r.account_id = old.account_id
    and r.owner_user_id = old.user_id
    and not public.has_permission(old.user_id, old.account_id, 'deals.work');
  return old;
end;
$$;

create trigger pass_departed_member_contacts_to_primary_owner
  after delete on public.accounts_memberships
  for each row execute function odb.pass_departed_member_contacts_to_primary_owner();

create trigger pass_demoted_member_contacts_to_primary_owner
  after update of account_role on public.accounts_memberships
  for each row execute function odb.pass_departed_member_contacts_to_primary_owner();
