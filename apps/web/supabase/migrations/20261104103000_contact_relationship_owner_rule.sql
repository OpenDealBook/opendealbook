create or replace function odb.refuse_contact_owner_who_cannot_read_profiles()
  returns trigger
  language plpgsql security definer
  set search_path = '' as $$
begin
  if not public.has_permission(new.owner_user_id, new.account_id, 'deals.work') then
    raise exception 'a contact owner must be a team member who can read contact profiles' using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger refuse_contact_owner_who_cannot_read_profiles
  before update on public.contact_relationship
  for each row when (old.owner_user_id is distinct from new.owner_user_id)
  execute function odb.refuse_contact_owner_who_cannot_read_profiles();
