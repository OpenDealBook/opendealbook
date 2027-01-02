begin;
select no_plan();

select tests.create_user('cod_' || name)
from unnest(array['owner', 'other_owner', 'removed', 'leaver', 'locked_out', 'locked_leaver', 'deleted', 'to_counsel', 'to_viewer', 'to_analyst', 'stays']) name;

select tests.login_as_service_role();
select public.create_team_account('COD Team', tests.get_uid('cod_owner'), 'cod-team');
select public.create_team_account('COD Other', tests.get_uid('cod_other_owner'), 'cod-other');
reset role;

insert into public.accounts_memberships (user_id, account_id, account_role)
select tests.get_uid('cod_' || name), tests.account_id('cod-team'), 'admin'
from unnest(array['removed', 'leaver', 'locked_out', 'locked_leaver', 'deleted', 'to_counsel', 'to_viewer', 'to_analyst', 'stays']) name;
insert into public.accounts_memberships (user_id, account_id, account_role)
values
  (tests.get_uid('cod_removed'), tests.account_id('cod-other'), 'admin'),
  (tests.get_uid('cod_deleted'), tests.account_id('cod-other'), 'admin');

create function pg_temp.add_contact(identifier text, team text, contact_name text) returns void
  language plpgsql as $$
begin
  perform tests.login_as(identifier);
  insert into public.contact (account_id, name) values (tests.account_id(team), contact_name);
  reset role;
end;
$$;

create function pg_temp.owner_of(contact_name text) returns uuid
  language sql as $$
  select r.owner_user_id
  from public.contact_relationship r
  join public.contact c on c.id = r.contact_id
  where c.name = contact_name;
$$;

select pg_temp.add_contact('cod_removed', 'cod-team', 'COD of removed');
select pg_temp.add_contact('cod_removed', 'cod-other', 'COD of removed elsewhere');
select pg_temp.add_contact('cod_leaver', 'cod-team', 'COD of leaver');
select pg_temp.add_contact('cod_locked_out', 'cod-team', 'COD of locked out');
select pg_temp.add_contact('cod_locked_leaver', 'cod-team', 'COD of locked leaver');
select pg_temp.add_contact('cod_deleted', 'cod-team', 'COD of deleted');
select pg_temp.add_contact('cod_deleted', 'cod-other', 'COD of deleted elsewhere');
select pg_temp.add_contact('cod_to_counsel', 'cod-team', 'COD of to_counsel');
select pg_temp.add_contact('cod_to_viewer', 'cod-team', 'COD of to_viewer');
select pg_temp.add_contact('cod_to_analyst', 'cod-team', 'COD of to_analyst');
select pg_temp.add_contact('cod_stays', 'cod-team', 'COD of stays');

select tests.login_as('cod_owner');
delete from public.accounts_memberships
where account_id = tests.account_id('cod-team') and user_id = tests.get_uid('cod_removed');
reset role;

select is(pg_temp.owner_of('COD of removed'), tests.get_uid('cod_owner'),
  'a removed member''s contact passes to the team''s primary owner');
select is(pg_temp.owner_of('COD of removed elsewhere'), tests.get_uid('cod_removed'),
  'a member removed from one team keeps their contact in another team they belong to');
select is(pg_temp.owner_of('COD of stays'), tests.get_uid('cod_stays'),
  'a member who stays keeps their contact');

select tests.login_as('cod_leaver');
delete from public.accounts_memberships
where account_id = tests.account_id('cod-team') and user_id = tests.get_uid('cod_leaver');
reset role;

select is(pg_temp.owner_of('COD of leaver'), tests.get_uid('cod_owner'),
  'the contact of a member who leaves passes to the team''s primary owner');

select tests.login_as('cod_owner');
update public.accounts_memberships set account_role = 'counsel'
where account_id = tests.account_id('cod-team') and user_id = tests.get_uid('cod_to_counsel');
update public.accounts_memberships set account_role = 'viewer'
where account_id = tests.account_id('cod-team') and user_id = tests.get_uid('cod_to_viewer');
update public.accounts_memberships set account_role = 'analyst'
where account_id = tests.account_id('cod-team') and user_id = tests.get_uid('cod_to_analyst');
reset role;

select is(pg_temp.owner_of('COD of to_counsel'), tests.get_uid('cod_owner'),
  'the contact of a member who becomes counsel passes to the team''s primary owner');
select is(pg_temp.owner_of('COD of to_viewer'), tests.get_uid('cod_owner'),
  'the contact of a member who becomes a viewer passes to the team''s primary owner');
select is(pg_temp.owner_of('COD of to_analyst'), tests.get_uid('cod_to_analyst'),
  'an admin who becomes an analyst keeps their contact');

select lives_ok(
  $$ delete from auth.users where id = tests.get_uid('cod_deleted'); set constraints all immediate $$,
  'a user who added and owns contacts in two teams can be deleted'
);
select is(pg_temp.owner_of('COD of deleted'), tests.get_uid('cod_owner'),
  'the contact of a deleted user passes to the team''s primary owner');
select is(pg_temp.owner_of('COD of deleted elsewhere'), tests.get_uid('cod_other_owner'),
  'their contact in the other team passes to that team''s primary owner');
select results_eq(
  $$ select created_by, updated_by from public.contact where name = 'COD of deleted' $$,
  $$ values (null::uuid, null::uuid) $$,
  'the contact of a deleted user no longer names who added or last changed it'
);

select pg_temp.add_contact('cod_other_owner', 'cod-other', 'COD of former owner');
select tests.login_as('cod_other_owner');
select public.transfer_team_account_ownership(tests.account_id('cod-other'), tests.get_uid('cod_removed'));
reset role;

select is(pg_temp.owner_of('COD of former owner'), tests.get_uid('cod_other_owner'),
  'a primary owner who transfers the team keeps their contact');

select tests.login_as('cod_other_owner');
delete from public.accounts_memberships
where account_id = tests.account_id('cod-other') and user_id = tests.get_uid('cod_other_owner');
reset role;

select is(pg_temp.owner_of('COD of former owner'), tests.get_uid('cod_removed'),
  'the contact of a former primary owner who leaves passes to the new primary owner');

update public.config set enable_team_account_billing = true;
update public.accounts set trial_ends_at = now() - interval '1 day'
where id = tests.account_id('cod-team');

select tests.login_as('cod_owner');
select lives_ok(
  $$ delete from public.accounts_memberships
     where account_id = tests.account_id('cod-team') and user_id = tests.get_uid('cod_locked_out') $$,
  'a locked team removes a member who owns a contact'
);
select throws_ok(
  $$ update public.contact_relationship set keep_in_touch = true
     where account_id = tests.account_id('cod-team') $$,
  '42501', 'team is read-only', 'the owner of a locked team cannot change a contact''s keep-in-touch switch'
);
reset role;

select is(pg_temp.owner_of('COD of locked out'), tests.get_uid('cod_owner'),
  'the contact of a member removed from a locked team passes to the primary owner');

select tests.login_as('cod_locked_leaver');
delete from public.accounts_memberships
where account_id = tests.account_id('cod-team') and user_id = tests.get_uid('cod_locked_leaver');
reset role;

select is(pg_temp.owner_of('COD of locked leaver'), tests.get_uid('cod_owner'),
  'the contact of a member who leaves a locked team passes to the primary owner');

select * from finish();
rollback;
