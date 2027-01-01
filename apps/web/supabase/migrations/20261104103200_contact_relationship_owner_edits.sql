alter policy contact_relationship_update on public.contact_relationship
  using (
    public.has_permission((select auth.uid()), account_id, 'deals.work')
    and (
      owner_user_id = (select auth.uid())
      or public.has_permission((select auth.uid()), account_id, 'deals.manage')
    )
  )
  with check (true);
