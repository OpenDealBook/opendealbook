begin;
select no_plan();

select tests.create_user('tb_' || name)
from unnest(array['owner', 'admin', 'deal_lead', 'analyst', 'member',
  'counsel', 'viewer', 'seller', 'broker', 'external_counsel', 'stranger']) name;

select tests.login_as_service_role();
select public.create_team_account('TB Team', tests.get_uid('tb_owner'), 'tb-team');
select public.create_team_account('TB Other', tests.get_uid('tb_owner'), 'tb-other');
reset role;

insert into public.accounts_memberships (user_id, account_id, account_role)
select tests.get_uid('tb_' || role), tests.account_id('tb-team'), role
from unnest(array['admin', 'deal_lead', 'analyst', 'member',
  'counsel', 'viewer', 'seller', 'broker', 'external_counsel']) role;

insert into public.firm (id, account_id, name)
values ('c7000000-0000-0000-0000-0000000000f1', tests.account_id('tb-team'), 'TB Firm One'),
       ('c7000000-0000-0000-0000-0000000000f2', tests.account_id('tb-team'), 'TB Firm Two');
insert into public.deal (id, account_id, firm_id)
values ('c7000000-0000-0000-0000-0000000000d1', tests.account_id('tb-team'), 'c7000000-0000-0000-0000-0000000000f1'),
       ('c7000000-0000-0000-0000-0000000000d2', tests.account_id('tb-team'), 'c7000000-0000-0000-0000-0000000000f2');

insert into public.contact (id, account_id, name, email, phone, company)
values ('c7000000-0000-0000-0000-0000000000c1', tests.account_id('tb-team'), 'Flagged', 'flagged@tb.test', '555-0101', 'Main Street'),
       ('c7000000-0000-0000-0000-0000000000c2', tests.account_id('tb-team'), 'On two deals', null, null, null),
       ('c7000000-0000-0000-0000-0000000000c3', tests.account_id('tb-team'), 'Attorney', null, null, null),
       ('c7000000-0000-0000-0000-0000000000c4', tests.account_id('tb-team'), 'On no deal', null, null, null),
       ('c7000000-0000-0000-0000-0000000000c5', tests.account_id('tb-other'), 'Other team', null, null, null);
update public.contact_relationship set is_broker = true
where contact_id in ('c7000000-0000-0000-0000-0000000000c1', 'c7000000-0000-0000-0000-0000000000c5');
insert into public.deal_contact (account_id, deal_id, contact_id, side, role)
values (tests.account_id('tb-team'), 'c7000000-0000-0000-0000-0000000000d1', 'c7000000-0000-0000-0000-0000000000c2', 'seller', 'broker'),
       (tests.account_id('tb-team'), 'c7000000-0000-0000-0000-0000000000d2', 'c7000000-0000-0000-0000-0000000000c2', 'buyer', 'broker'),
       (tests.account_id('tb-team'), 'c7000000-0000-0000-0000-0000000000d1', 'c7000000-0000-0000-0000-0000000000c3', 'buyer', 'attorney');

select tests.login_as('tb_owner');
select bag_eq(
  $$ select name::text, email::text, phone, company from public.team_brokers(tests.account_id('tb-team')) $$,
  $$ values ('Flagged', 'flagged@tb.test', '555-0101', 'Main Street'), ('On two deals', null, null, null) $$,
  'a team''s brokers are its contacts flagged broker or holding the broker role on any deal, each once'
);
reset role;

create function pg_temp.brokers_listed_for(identifier text) returns int
  language plpgsql as $$
declare
  seen int;
begin
  perform tests.login_as(identifier);
  select count(*) into seen from public.team_brokers(tests.account_id('tb-team'));
  reset role;
  return seen;
end;
$$;

select is(pg_temp.brokers_listed_for('tb_' || role), 2, role || ' lists the brokers')
from unnest(array['owner', 'admin', 'deal_lead', 'analyst', 'member']) role;

select is(pg_temp.brokers_listed_for('tb_' || role), 0, role || ' lists no brokers')
from unnest(array['counsel', 'viewer', 'seller', 'broker', 'external_counsel', 'stranger']) role;

select * from finish();
rollback;
