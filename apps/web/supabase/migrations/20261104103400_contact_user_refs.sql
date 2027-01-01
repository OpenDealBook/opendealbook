alter table public.contact
  drop constraint contact_created_by_fkey,
  drop constraint contact_updated_by_fkey,
  add constraint contact_created_by_fkey foreign key (created_by) references auth.users on delete set null,
  add constraint contact_updated_by_fkey foreign key (updated_by) references auth.users on delete set null;

create or replace trigger contact_user_tracking
  before insert or update on public.contact
  for each row when (pg_trigger_depth() = 0) execute function public.set_user_tracking();
