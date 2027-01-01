create trigger pass_demoted_member_contacts_to_primary_owner
  after update of account_role on public.accounts_memberships
  for each row execute function odb.pass_departed_member_contacts_to_primary_owner();
