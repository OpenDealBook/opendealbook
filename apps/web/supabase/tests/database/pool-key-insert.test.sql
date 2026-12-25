begin;
select no_plan();

select tests.create_user('pool_key_owner');

select tests.login_as_service_role();
select public.create_team_account('Pool Key Team', tests.get_uid('pool_key_owner'), 'pool-key-team');
select public.create_team_account('Pool Key Other', tests.get_uid('pool_key_owner'), 'pool-key-other');
select public.create_team_account('Pool Key Gone', tests.get_uid('pool_key_owner'), 'pool-key-gone');

select public.append_deal_event(d.id, 'deal', d.id, 'deal.created',
  jsonb_build_object('account_id', tests.account_id(d.slug), 'firm_id', tests.create_firm(tests.account_id(d.slug)),
    'owner_user_id', tests.get_uid('pool_key_owner'), 'description', d.slug), null, 'service')
from (values
  ('d7000000-0000-0000-0000-000000000001'::uuid, 'pool-key-team'),
  ('d7000000-0000-0000-0000-000000000002'::uuid, 'pool-key-gone'),
  ('d7000000-0000-0000-0000-000000000003'::uuid, 'pool-key-team')) as d (id, slug);

create temp table gone_team as select tests.account_id('pool-key-gone') as id;
delete from public.accounts where slug = 'pool-key-gone';

create function pg_temp.activity_row(fields jsonb) returns jsonb language sql as $$
  select jsonb_build_object(
    'region', null, 'naics3', null, 'industry_short', null, 'created_quarter', null,
    'confidence', null, 'asking_price_banded', null, 'loi_price_banded', null,
    'furthest_stage', null, 'outcome', null, 'outcome_reason', null, 'loss_reason', null
  ) || fields;
$$;
create function pg_temp.comp_row(fields jsonb) returns jsonb language sql as $$
  select jsonb_build_object(
    'region', null, 'naics3', null, 'industry_short', null, 'close_quarter', null,
    'sale_price_banded', null, 'revenue_banded', null, 'sde_banded', null, 'sde_multiple', null,
    'outcome', null
  ) || fields;
$$;

select is(
  public.insert_activity_pool_key('PK-A1', 'd7000000-0000-0000-0000-000000000001', tests.account_id('pool-key-team'), 'fp'),
  true,
  'insert_activity_pool_key reports a key written while the team exists'
);
select is(
  (select account_id from public.activity_pool_key where pseudonym = 'PK-A1'),
  tests.account_id('pool-key-team'),
  'the activity key links the pseudonym to the team'
);
select is(
  public.insert_activity_pool_key('PK-A2', 'd7000000-0000-0000-0000-000000000002', (select id from gone_team), 'fp'),
  false,
  'insert_activity_pool_key reports no key once the team is gone'
);
select is_empty(
  $$ select 1 from public.activity_pool_key where pseudonym = 'PK-A2' $$,
  'no activity key is written once the team is gone'
);
select throws_ok(
  $$ select public.insert_activity_pool_key('PK-A4', 'd7000000-0000-0000-0000-000000000001', tests.account_id('pool-key-team'), 'fp') $$,
  '23505',
  null,
  'insert_activity_pool_key refuses a second key for a deal'
);
select is(
  public.ensure_activity_pool_key('PK-A5', 'd7000000-0000-0000-0000-000000000002', (select id from gone_team), 'fp'),
  null,
  'ensure_activity_pool_key returns no pseudonym once the team is gone'
);
select is_empty(
  $$ select 1 from public.activity_pool_key where pseudonym = 'PK-A5' $$,
  'ensure_activity_pool_key writes no key once the team is gone'
);
select is(
  public.ensure_activity_pool_key('PK-A6', 'd7000000-0000-0000-0000-000000000003', tests.account_id('pool-key-team'), 'fp'),
  'PK-A6',
  'ensure_activity_pool_key returns the pseudonym it wrote while the team exists'
);
select is(
  (select account_id from public.activity_pool_key where pseudonym = 'PK-A6'),
  tests.account_id('pool-key-team'),
  'ensure_activity_pool_key links the pseudonym to the team'
);
select is(
  public.ensure_activity_pool_key('PK-A3', 'd7000000-0000-0000-0000-000000000003', tests.account_id('pool-key-team'), 'fp'),
  'PK-A6',
  'ensure_activity_pool_key returns the existing pseudonym when the deal already has a key'
);
select lives_ok(
  $$ insert into public.activity_pool_key (pseudonym, deal_id, account_id, fingerprint) values
       ('PK-AR1', null, tests.account_id('pool-key-team'), 'fp'),
       ('PK-AR2', null, tests.account_id('pool-key-team'), 'fp') $$,
  'released activity keys with no deal do not collide'
);
select throws_ok(
  $$ insert into public.activity_pool (pseudonym) values ('PK-A1'), ('PK-A1') $$,
  '23505',
  null,
  'a pseudonym holds one activity_pool row'
);
select is(
  public.write_activity_pool_row('PK-A6', 'd7000000-0000-0000-0000-000000000003', 5, pg_temp.activity_row('{"furthest_stage": "fifth", "naics3": "541"}')),
  'written',
  'write_activity_pool_row writes the first row'
);
select is(
  (select furthest_stage from public.activity_pool where pseudonym = 'PK-A6'),
  'fifth',
  'the first activity_pool row holds its values'
);
select is(
  (select naics3 from public.activity_pool where pseudonym = 'PK-A6'),
  '541',
  'the first activity_pool row holds its naics3'
);
select is(
  public.write_activity_pool_row('PK-A6', 'd7000000-0000-0000-0000-000000000003', 4, pg_temp.activity_row('{"furthest_stage": "fourth"}')),
  'stale',
  'write_activity_pool_row refuses an older event'
);
select is(
  (select furthest_stage from public.activity_pool where pseudonym = 'PK-A6'),
  'fifth',
  'an older event leaves the activity_pool row alone'
);
select is(
  (select written_through_seq from public.activity_pool_key where pseudonym = 'PK-A6'),
  5::bigint,
  'an older event leaves the activity key where it was'
);
select is(
  public.write_activity_pool_row('PK-A6', 'd7000000-0000-0000-0000-000000000003', 5, pg_temp.activity_row('{"furthest_stage": "fifth again"}')),
  'written',
  'write_activity_pool_row lets a retry of the same event write'
);
select is(
  (select furthest_stage from public.activity_pool where pseudonym = 'PK-A6'),
  'fifth again',
  'a retry of the same event replaces the activity_pool row'
);
update public.activity_pool set furthest_stage = 'old worker' where pseudonym = 'PK-A6';
select is(
  public.write_activity_pool_row('PK-A6', 'd7000000-0000-0000-0000-000000000003', 6, pg_temp.activity_row('{"furthest_stage": "sixth"}')),
  'written',
  'write_activity_pool_row corrects an activity_pool row an old worker wrote'
);
select is(
  (select furthest_stage from public.activity_pool where pseudonym = 'PK-A6'),
  'sixth',
  'the corrected activity_pool row holds the newer values'
);
select is(
  public.write_activity_pool_row('PK-A2', 'd7000000-0000-0000-0000-000000000003', 7, pg_temp.activity_row('{"furthest_stage": "seventh"}')),
  'gone',
  'write_activity_pool_row reports a missing key'
);
select is_empty(
  $$ select 1 from public.activity_pool where pseudonym = 'PK-A2' $$,
  'a missing key writes no activity_pool row'
);
select throws_ok(
  $$ select public.write_activity_pool_row('PK-A6', 'd7000000-0000-0000-0000-000000000003', 8, pg_temp.activity_row('{}') - 'region') $$,
  '22023',
  null,
  'write_activity_pool_row refuses a row with a missing field'
);
select throws_ok(
  $$ select public.write_activity_pool_row('PK-A6', 'd7000000-0000-0000-0000-000000000003', 8, pg_temp.activity_row('{"outcom": "won"}')) $$,
  '22023',
  null,
  'write_activity_pool_row refuses a row with an unknown field'
);
select throws_ok(
  $$ select public.write_activity_pool_row('PK-A6', 'd7000000-0000-0000-0000-000000000003', 8, null) $$,
  '22023',
  null,
  'write_activity_pool_row refuses a missing row'
);
select throws_ok(
  $$ select public.write_activity_pool_row('PK-A6', 'd7000000-0000-0000-0000-000000000003', null, pg_temp.activity_row('{}')) $$,
  '22004',
  null,
  'write_activity_pool_row refuses a missing event number'
);
select is(
  (select written_through_seq from public.activity_pool_key where pseudonym = 'PK-A6'),
  6::bigint,
  'a refused activity write leaves the key where it was'
);
reset role;
update public.deal set account_id = tests.account_id('pool-key-other'), firm_id = tests.create_firm(tests.account_id('pool-key-other'))
  where id = 'd7000000-0000-0000-0000-000000000003';
select tests.login_as_service_role();
select is(
  public.ensure_activity_pool_key('PK-A7', 'd7000000-0000-0000-0000-000000000003', tests.account_id('pool-key-other'), 'fp'),
  'PK-A6',
  'ensure_activity_pool_key returns a moved deal''s existing pseudonym'
);
select is(
  public.write_activity_pool_row('PK-A6', 'd7000000-0000-0000-0000-000000000003', 9, pg_temp.activity_row('{"furthest_stage": "moved"}')),
  'moved',
  'write_activity_pool_row reports a moved deal'
);
select is(
  (select furthest_stage from public.activity_pool where pseudonym = 'PK-A6'),
  'sixth',
  'a moved deal leaves the activity_pool row alone'
);
select is(
  (select written_through_seq from public.activity_pool_key where pseudonym = 'PK-A6'),
  6::bigint,
  'a moved deal leaves the activity key where it was'
);
reset role;
update public.deal set account_id = tests.account_id('pool-key-team'), firm_id = tests.create_firm(tests.account_id('pool-key-team'))
  where id = 'd7000000-0000-0000-0000-000000000003';
select tests.login_as_service_role();
update public.activity_pool_key set deal_id = null where pseudonym = 'PK-A6';
select is(
  public.write_activity_pool_row('PK-A6', 'd7000000-0000-0000-0000-000000000003', 7, pg_temp.activity_row('{"furthest_stage": "seventh"}')),
  'gone',
  'write_activity_pool_row reports a key released by a deal delete'
);
select is(
  (select furthest_stage from public.activity_pool where pseudonym = 'PK-A6'),
  'sixth',
  'a released key leaves the activity_pool row alone'
);

select is(
  public.insert_comp_pool_key('PK-C1', 'd7000000-0000-0000-0000-000000000001', tests.account_id('pool-key-team'), 'fp'),
  true,
  'insert_comp_pool_key reports a key written while the team exists'
);
select is(
  (select account_id from public.comp_pool_key where pseudonym = 'PK-C1'),
  tests.account_id('pool-key-team'),
  'the comp key links the pseudonym to the team'
);
select is(
  public.insert_comp_pool_key('PK-C2', 'd7000000-0000-0000-0000-000000000002', (select id from gone_team), 'fp'),
  false,
  'insert_comp_pool_key reports no key once the team is gone'
);
select is_empty(
  $$ select 1 from public.comp_pool_key where pseudonym = 'PK-C2' $$,
  'no comp key is written once the team is gone'
);
select throws_ok(
  $$ select public.insert_comp_pool_key('PK-C4', 'd7000000-0000-0000-0000-000000000001', tests.account_id('pool-key-team'), 'fp') $$,
  '23505',
  null,
  'insert_comp_pool_key refuses a second key for a deal'
);
select is(
  public.ensure_comp_pool_key('PK-C5', 'd7000000-0000-0000-0000-000000000002', (select id from gone_team), 'fp'),
  null,
  'ensure_comp_pool_key returns no pseudonym once the team is gone'
);
select is_empty(
  $$ select 1 from public.comp_pool_key where pseudonym = 'PK-C5' $$,
  'ensure_comp_pool_key writes no key once the team is gone'
);
select is(
  public.ensure_comp_pool_key('PK-C6', 'd7000000-0000-0000-0000-000000000003', tests.account_id('pool-key-team'), 'fp'),
  'PK-C6',
  'ensure_comp_pool_key returns the pseudonym it wrote while the team exists'
);
select is(
  (select account_id from public.comp_pool_key where pseudonym = 'PK-C6'),
  tests.account_id('pool-key-team'),
  'ensure_comp_pool_key links the pseudonym to the team'
);
select is(
  public.ensure_comp_pool_key('PK-C3', 'd7000000-0000-0000-0000-000000000003', tests.account_id('pool-key-team'), 'fp'),
  'PK-C6',
  'ensure_comp_pool_key returns the existing pseudonym when the deal already has a key'
);
select lives_ok(
  $$ insert into public.comp_pool_key (pseudonym, deal_id, account_id, fingerprint) values
       ('PK-CR1', null, tests.account_id('pool-key-team'), 'fp'),
       ('PK-CR2', null, tests.account_id('pool-key-team'), 'fp') $$,
  'released comp keys with no deal do not collide'
);
select throws_ok(
  $$ insert into public.comp_pool (pseudonym) values ('PK-C1'), ('PK-C1') $$,
  '23505',
  null,
  'a pseudonym holds one comp_pool row'
);
select is(
  public.write_comp_pool_row('PK-C6', 'd7000000-0000-0000-0000-000000000003', 5, pg_temp.comp_row('{"outcome": "fifth", "naics3": "541"}')),
  'written',
  'write_comp_pool_row writes the first row'
);
select is(
  (select outcome from public.comp_pool where pseudonym = 'PK-C6'),
  'fifth',
  'the first comp_pool row holds its values'
);
select is(
  (select naics3 from public.comp_pool where pseudonym = 'PK-C6'),
  '541',
  'the first comp_pool row holds its naics3'
);
select is(
  public.write_comp_pool_row('PK-C6', 'd7000000-0000-0000-0000-000000000003', 4, pg_temp.comp_row('{"outcome": "fourth"}')),
  'stale',
  'write_comp_pool_row refuses an older event'
);
select is(
  (select outcome from public.comp_pool where pseudonym = 'PK-C6'),
  'fifth',
  'an older event leaves the comp_pool row alone'
);
select is(
  (select written_through_seq from public.comp_pool_key where pseudonym = 'PK-C6'),
  5::bigint,
  'an older event leaves the comp key where it was'
);
select is(
  public.write_comp_pool_row('PK-C6', 'd7000000-0000-0000-0000-000000000003', 5, pg_temp.comp_row('{"outcome": "fifth again"}')),
  'written',
  'write_comp_pool_row lets a retry of the same event write'
);
select is(
  (select outcome from public.comp_pool where pseudonym = 'PK-C6'),
  'fifth again',
  'a retry of the same event replaces the comp_pool row'
);
update public.comp_pool set outcome = 'old worker' where pseudonym = 'PK-C6';
select is(
  public.write_comp_pool_row('PK-C6', 'd7000000-0000-0000-0000-000000000003', 6, pg_temp.comp_row('{"outcome": "sixth"}')),
  'written',
  'write_comp_pool_row corrects a comp_pool row an old worker wrote'
);
select is(
  (select outcome from public.comp_pool where pseudonym = 'PK-C6'),
  'sixth',
  'the corrected comp_pool row holds the newer values'
);
select is(
  public.write_comp_pool_row('PK-C2', 'd7000000-0000-0000-0000-000000000003', 7, pg_temp.comp_row('{"outcome": "seventh"}')),
  'gone',
  'write_comp_pool_row reports a missing key'
);
select is_empty(
  $$ select 1 from public.comp_pool where pseudonym = 'PK-C2' $$,
  'a missing key writes no comp_pool row'
);
select throws_ok(
  $$ select public.write_comp_pool_row('PK-C6', 'd7000000-0000-0000-0000-000000000003', 8, pg_temp.comp_row('{}') - 'region') $$,
  '22023',
  null,
  'write_comp_pool_row refuses a row with a missing field'
);
select throws_ok(
  $$ select public.write_comp_pool_row('PK-C6', 'd7000000-0000-0000-0000-000000000003', 8, pg_temp.comp_row('{"outcom": "won"}')) $$,
  '22023',
  null,
  'write_comp_pool_row refuses a row with an unknown field'
);
select throws_ok(
  $$ select public.write_comp_pool_row('PK-C6', 'd7000000-0000-0000-0000-000000000003', 8, null) $$,
  '22023',
  null,
  'write_comp_pool_row refuses a missing row'
);
select throws_ok(
  $$ select public.write_comp_pool_row('PK-C6', 'd7000000-0000-0000-0000-000000000003', null, pg_temp.comp_row('{}')) $$,
  '22004',
  null,
  'write_comp_pool_row refuses a missing event number'
);
select is(
  (select written_through_seq from public.comp_pool_key where pseudonym = 'PK-C6'),
  6::bigint,
  'a refused comp write leaves the key where it was'
);
reset role;
update public.deal set account_id = tests.account_id('pool-key-other'), firm_id = tests.create_firm(tests.account_id('pool-key-other'))
  where id = 'd7000000-0000-0000-0000-000000000003';
select tests.login_as_service_role();
select is(
  public.ensure_comp_pool_key('PK-C7', 'd7000000-0000-0000-0000-000000000003', tests.account_id('pool-key-other'), 'fp'),
  'PK-C6',
  'ensure_comp_pool_key returns a moved deal''s existing pseudonym'
);
select is(
  public.write_comp_pool_row('PK-C6', 'd7000000-0000-0000-0000-000000000003', 9, pg_temp.comp_row('{"outcome": "moved"}')),
  'moved',
  'write_comp_pool_row reports a moved deal'
);
select is(
  (select outcome from public.comp_pool where pseudonym = 'PK-C6'),
  'sixth',
  'a moved deal leaves the comp_pool row alone'
);
select is(
  (select written_through_seq from public.comp_pool_key where pseudonym = 'PK-C6'),
  6::bigint,
  'a moved deal leaves the comp key where it was'
);
reset role;
update public.deal set account_id = tests.account_id('pool-key-team'), firm_id = tests.create_firm(tests.account_id('pool-key-team'))
  where id = 'd7000000-0000-0000-0000-000000000003';
select tests.login_as_service_role();
update public.comp_pool_key set deal_id = null where pseudonym = 'PK-C6';
select is(
  public.write_comp_pool_row('PK-C6', 'd7000000-0000-0000-0000-000000000003', 7, pg_temp.comp_row('{"outcome": "seventh"}')),
  'gone',
  'write_comp_pool_row reports a key released by a deal delete'
);
select is(
  (select outcome from public.comp_pool where pseudonym = 'PK-C6'),
  'sixth',
  'a released key leaves the comp_pool row alone'
);

select tests.login_as('pool_key_owner');
select throws_ok(
  $$ select public.insert_activity_pool_key('PK-X1', 'd7000000-0000-0000-0000-000000000001', tests.account_id('pool-key-team'), 'fp') $$,
  '42501',
  null,
  'authenticated cannot call insert_activity_pool_key'
);
select throws_ok(
  $$ select public.insert_comp_pool_key('PK-X2', 'd7000000-0000-0000-0000-000000000001', tests.account_id('pool-key-team'), 'fp') $$,
  '42501',
  null,
  'authenticated cannot call insert_comp_pool_key'
);
select throws_ok(
  $$ select public.ensure_activity_pool_key('PK-X5', 'd7000000-0000-0000-0000-000000000001', tests.account_id('pool-key-team'), 'fp') $$,
  '42501',
  null,
  'authenticated cannot call ensure_activity_pool_key'
);
select throws_ok(
  $$ select public.ensure_comp_pool_key('PK-X6', 'd7000000-0000-0000-0000-000000000001', tests.account_id('pool-key-team'), 'fp') $$,
  '42501',
  null,
  'authenticated cannot call ensure_comp_pool_key'
);
select throws_ok(
  $$ select public.write_activity_pool_row('PK-X9', 'd7000000-0000-0000-0000-000000000001', 1, '{}') $$,
  '42501',
  null,
  'authenticated cannot call write_activity_pool_row'
);
select throws_ok(
  $$ select public.write_comp_pool_row('PK-X10', 'd7000000-0000-0000-0000-000000000001', 1, '{}') $$,
  '42501',
  null,
  'authenticated cannot call write_comp_pool_row'
);

select tests.logout();
select throws_ok(
  $$ select public.insert_activity_pool_key('PK-X3', 'd7000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000000', 'fp') $$,
  '42501',
  null,
  'anon cannot call insert_activity_pool_key'
);
select throws_ok(
  $$ select public.insert_comp_pool_key('PK-X4', 'd7000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000000', 'fp') $$,
  '42501',
  null,
  'anon cannot call insert_comp_pool_key'
);
select throws_ok(
  $$ select public.ensure_activity_pool_key('PK-X7', 'd7000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000000', 'fp') $$,
  '42501',
  null,
  'anon cannot call ensure_activity_pool_key'
);
select throws_ok(
  $$ select public.ensure_comp_pool_key('PK-X8', 'd7000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000000', 'fp') $$,
  '42501',
  null,
  'anon cannot call ensure_comp_pool_key'
);
select throws_ok(
  $$ select public.write_activity_pool_row('PK-X11', 'd7000000-0000-0000-0000-000000000001', 1, '{}') $$,
  '42501',
  null,
  'anon cannot call write_activity_pool_row'
);
select throws_ok(
  $$ select public.write_comp_pool_row('PK-X12', 'd7000000-0000-0000-0000-000000000001', 1, '{}') $$,
  '42501',
  null,
  'anon cannot call write_comp_pool_row'
);

select * from finish();
rollback;
