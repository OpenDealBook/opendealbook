begin;
select no_plan();

select tests.create_user('cr_' || name)
from unnest(array['owner', 'admin', 'deal_lead', 'analyst', 'member',
  'counsel', 'viewer', 'seller', 'broker', 'external_counsel', 'stranger']) name;

select tests.login_as_service_role();
select public.create_team_account('CR Team', tests.get_uid('cr_owner'), 'cr-team');
reset role;

insert into public.accounts_memberships (user_id, account_id, account_role)
select tests.get_uid('cr_' || role), tests.account_id('cr-team'), role
from unnest(array['admin', 'deal_lead', 'analyst', 'member',
  'counsel', 'viewer', 'seller', 'broker', 'external_counsel']) role;

select tests.login_as('cr_admin');
insert into public.contact (id, account_id, name)
values ('c4000000-0000-0000-0000-0000000000c1', tests.account_id('cr-team'), 'Added by the admin');

select results_eq(
  $$ select owner_user_id, follow_up_on, is_broker, keep_in_touch from public.contact_relationship
     where contact_id = 'c4000000-0000-0000-0000-0000000000c1' $$,
  $$ values (tests.get_uid('cr_admin'), null::date, false, null::boolean) $$,
  'a new contact is owned by whoever added it, with no follow-up, not a broker, keep-in-touch unset'
);

select tests.login_as_service_role();
insert into public.contact (id, account_id, email, source)
values ('c4000000-0000-0000-0000-0000000000c2', tests.account_id('cr-team'), 'found@cr.test', 'email_lookup');
reset role;

select is(
  (select owner_user_id from public.contact_relationship where contact_id = 'c4000000-0000-0000-0000-0000000000c2'),
  tests.get_uid('cr_owner'),
  'a contact created with no user behind it is owned by the team''s primary owner'
);

create function pg_temp.relationships_read_by(identifier text) returns int
  language plpgsql as $$
declare
  seen int;
begin
  perform tests.login_as(identifier);
  select count(*) into seen from public.contact_relationship;
  reset role;
  return seen;
end;
$$;

select is(pg_temp.relationships_read_by('cr_' || role), 2, role || ' reads relationship data')
from unnest(array['owner', 'admin', 'deal_lead', 'analyst', 'member']) role;

select is(pg_temp.relationships_read_by('cr_' || role), 0, role || ' reads no relationship data')
from unnest(array['counsel', 'viewer', 'seller', 'broker', 'external_counsel', 'stranger']) role;

create function pg_temp.keep_in_touch_after_write_by(identifier text) returns boolean
  language plpgsql as $$
declare
  saved boolean;
begin
  update public.contact_relationship set keep_in_touch = null
  where contact_id = 'c4000000-0000-0000-0000-0000000000c1';
  perform tests.login_as(identifier);
  update public.contact_relationship set keep_in_touch = true
  where contact_id = 'c4000000-0000-0000-0000-0000000000c1';
  reset role;
  select keep_in_touch into saved from public.contact_relationship
  where contact_id = 'c4000000-0000-0000-0000-0000000000c1';
  return saved;
end;
$$;

select is(pg_temp.keep_in_touch_after_write_by('cr_' || role), true, role || ' turns keep-in-touch on')
from unnest(array['owner', 'admin', 'deal_lead']) role;

select is(pg_temp.keep_in_touch_after_write_by('cr_' || role), null, role || ' cannot turn keep-in-touch on for a contact they do not own')
from unnest(array['analyst', 'member', 'counsel', 'viewer', 'seller', 'broker', 'external_counsel', 'stranger']) role;

select tests.login_as('cr_deal_lead');
update public.contact_relationship
set owner_user_id = tests.get_uid('cr_analyst'), follow_up_on = '2027-03-01', is_broker = true, keep_in_touch = false
where contact_id = 'c4000000-0000-0000-0000-0000000000c1';
select results_eq(
  $$ select owner_user_id, follow_up_on, is_broker, keep_in_touch from public.contact_relationship
     where contact_id = 'c4000000-0000-0000-0000-0000000000c1' $$,
  $$ values (tests.get_uid('cr_analyst'), '2027-03-01'::date, true, false) $$,
  'a deal lead sets the owner, follow-up date, broker flag and keep-in-touch off'
);

select tests.login_as('cr_analyst');
select results_eq(
  $$ update public.contact_relationship set follow_up_on = '2027-04-01', is_broker = false, keep_in_touch = true
     where contact_id = 'c4000000-0000-0000-0000-0000000000c1' returning follow_up_on, is_broker, keep_in_touch $$,
  $$ values ('2027-04-01'::date, false, true) $$,
  'an analyst sets the follow-up date, broker flag and keep-in-touch on a contact they own'
);
select results_eq(
  $$ update public.contact_relationship set owner_user_id = tests.get_uid('cr_member')
     where contact_id = 'c4000000-0000-0000-0000-0000000000c1' returning owner_user_id $$,
  array[tests.get_uid('cr_member')],
  'an analyst hands a contact they own to a member'
);
update public.contact_relationship set keep_in_touch = false
where contact_id = 'c4000000-0000-0000-0000-0000000000c1';
select is(
  (select keep_in_touch from public.contact_relationship where contact_id = 'c4000000-0000-0000-0000-0000000000c1'),
  true,
  'an analyst cannot change a contact they have handed away'
);
select tests.login_as('cr_member');
select results_eq(
  $$ update public.contact_relationship set keep_in_touch = false
     where contact_id = 'c4000000-0000-0000-0000-0000000000c1' returning keep_in_touch $$,
  array[false],
  'a member changes a contact they own'
);
select tests.login_as('cr_deal_lead');

select throws_ok(
  format(
    $$ update public.contact_relationship set owner_user_id = %L
       where contact_id = 'c4000000-0000-0000-0000-0000000000c1' $$,
    tests.get_uid('cr_' || role)
  ),
  '23514',
  'a contact owner must be a team member who can read contact profiles',
  role || ' cannot be made a contact''s owner'
)
from unnest(array['stranger', 'counsel', 'viewer', 'seller', 'broker', 'external_counsel']) role;

select results_eq(
  format(
    $$ update public.contact_relationship set owner_user_id = %1$L
       where contact_id = 'c4000000-0000-0000-0000-0000000000c1' returning owner_user_id $$,
    tests.get_uid('cr_' || role)
  ),
  array[tests.get_uid('cr_' || role)],
  role || ' can be made a contact''s owner'
)
from unnest(array['owner', 'admin', 'deal_lead', 'analyst', 'member']) role;

delete from public.contact where id = 'c4000000-0000-0000-0000-0000000000c1';
reset role;
select is(
  (select count(*)::int from public.contact_relationship where contact_id = 'c4000000-0000-0000-0000-0000000000c1'),
  0,
  'deleting a contact deletes its relationship data'
);

update public.contact_relationship set owner_user_id = tests.get_uid('cr_analyst')
where contact_id = 'c4000000-0000-0000-0000-0000000000c2';
update public.accounts_memberships set account_role = 'counsel'
where user_id = tests.get_uid('cr_analyst') and account_id = tests.account_id('cr-team');
select tests.login_as('cr_analyst');
update public.contact_relationship set keep_in_touch = true;
reset role;
select is(
  (select keep_in_touch from public.contact_relationship where contact_id = 'c4000000-0000-0000-0000-0000000000c2'),
  null,
  'a contact owner whose role becomes counsel can no longer change it'
);

select tests.create_user('cr_leaving_owner');
select tests.login_as_service_role();
select public.create_team_account('CR Leaving Team', tests.get_uid('cr_leaving_owner'), 'cr-leaving-team');
insert into public.contact (id, account_id, email, source)
values ('c4000000-0000-0000-0000-0000000000c3', tests.account_id('cr-leaving-team'), 'leaving@cr.test', 'email_lookup');
reset role;

select lives_ok(
  $$ delete from auth.users where id = tests.get_uid('cr_leaving_owner'); set constraints all immediate $$,
  'a primary owner who owns a contact can delete their account'
);
select is_empty(
  $$ select id from public.contact where id = 'c4000000-0000-0000-0000-0000000000c3'
     union all
     select contact_id from public.contact_relationship where contact_id = 'c4000000-0000-0000-0000-0000000000c3' $$,
  'the deleted primary owner''s team takes its contacts and their relationship data with it'
);

select * from finish();
rollback;
