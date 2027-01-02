begin;
select no_plan();

select tests.create_user('bb_owner');
select tests.create_user('bb_analyst');
select tests.create_user('bb_member');
select tests.create_user('bb_counsel');
select tests.create_user('bb_viewer');
select tests.create_user('bb_rival');

select tests.login_as_service_role();
select public.create_team_account('BB Team', tests.get_uid('bb_owner'), 'bb-team');
select public.create_team_account('BB Rival', tests.get_uid('bb_rival'), 'bb-rival');
insert into public.accounts_memberships (account_id, user_id, account_role) values
  (tests.account_id('bb-team'), tests.get_uid('bb_analyst'), 'analyst'),
  (tests.account_id('bb-team'), tests.get_uid('bb_member'), 'member'),
  (tests.account_id('bb-team'), tests.get_uid('bb_counsel'), 'counsel'),
  (tests.account_id('bb-team'), tests.get_uid('bb_viewer'), 'viewer');

insert into public.contact (id, account_id, name) values
  ('bb000000-0000-0000-0000-0000000000c1', tests.account_id('bb-team'), 'Ann Attorney'),
  ('bb000000-0000-0000-0000-0000000000c2', tests.account_id('bb-team'), 'Ben Banker'),
  ('bb000000-0000-0000-0000-0000000000c3', tests.account_id('bb-rival'), 'Rae Rival');

select tests.login_as('bb_owner');
select public.append_deal_event('bb000000-0000-0000-0000-0000000000d1', 'deal',
  'bb000000-0000-0000-0000-0000000000d1', 'deal.created',
  jsonb_build_object('account_id', tests.account_id('bb-team'),
    'firm_id', tests.create_firm(tests.account_id('bb-team')), 'description', 'Bakery'));

create function pg_temp.brought_by() returns uuid language sql as $$
  select broker_contact_id from public.deal where id = 'bb000000-0000-0000-0000-0000000000d1';
$$;
create function pg_temp.update_deal(payload jsonb) returns void language sql as $$
  select public.append_deal_event('bb000000-0000-0000-0000-0000000000d1', 'deal',
    'bb000000-0000-0000-0000-0000000000d1', 'deal.updated', payload);
$$;
create function pg_temp.set_brought_by(payload jsonb) returns void language sql as $$
  select public.append_deal_event('bb000000-0000-0000-0000-0000000000d1', 'deal',
    'bb000000-0000-0000-0000-0000000000d1', 'deal.brought_by_set', payload);
$$;

select is(pg_temp.brought_by(), null, 'a deal has no brought by contact until someone sets it');

select pg_temp.set_brought_by('{"broker_contact_id": "bb000000-0000-0000-0000-0000000000c1"}');
select is(pg_temp.brought_by(), 'bb000000-0000-0000-0000-0000000000c1'::uuid,
  'a deal manager sets who brought the deal');
select is(
  (select is_broker from public.contact_relationship where contact_id = 'bb000000-0000-0000-0000-0000000000c1'),
  false, 'bringing a deal does not make a contact a broker');

select pg_temp.set_brought_by('{"broker_contact_id": "bb000000-0000-0000-0000-0000000000c2"}');
select is(pg_temp.brought_by(), 'bb000000-0000-0000-0000-0000000000c2'::uuid,
  'a deal manager changes who brought the deal');

select pg_temp.update_deal('{"notes": "call back Monday"}');
select is(pg_temp.brought_by(), 'bb000000-0000-0000-0000-0000000000c2'::uuid,
  'an unrelated edit keeps who brought the deal');

select pg_temp.set_brought_by('{"broker_contact_id": null}');
select is(pg_temp.brought_by(), null, 'a deal manager clears who brought the deal');
select pg_temp.set_brought_by('{"broker_contact_id": "bb000000-0000-0000-0000-0000000000c2"}');

select throws_ok(
  $$ select pg_temp.set_brought_by('{"broker_contact_id": "bb000000-0000-0000-0000-0000000000ff"}') $$,
  '23503', null, 'a contact that does not exist cannot be picked');

select throws_ok(
  $$ select pg_temp.set_brought_by('{"broker_contact_id": "bb000000-0000-0000-0000-0000000000c3"}') $$,
  '42501', 'rows cannot link across teams', 'a contact of another team cannot be picked');

select tests.login_as('bb_analyst');
select lives_ok(
  $$ select pg_temp.set_brought_by('{"broker_contact_id": "bb000000-0000-0000-0000-0000000000c1"}') $$,
  'an analyst sets who brought the deal');
select is(pg_temp.brought_by(), 'bb000000-0000-0000-0000-0000000000c1'::uuid, 'the analyst''s pick is on the deal');
select lives_ok(
  $$ select pg_temp.set_brought_by('{"broker_contact_id": null}') $$,
  'an analyst clears who brought the deal');
select is(pg_temp.brought_by(), null, 'the analyst''s clear is on the deal');
select throws_ok(
  $$ select pg_temp.update_deal('{"notes": "analyst edit", "broker_contact_id": "bb000000-0000-0000-0000-0000000000c1"}') $$,
  '42501', 'not authorized to append deal.updated on deal bb000000-0000-0000-0000-0000000000d1: needs deals.manage',
  'an analyst cannot make an ordinary deal edit');
select pg_temp.set_brought_by('{"broker_contact_id": null, "notes": "smuggled", "asking_price": 1}');
select is(
  (select notes || '/' || coalesce(asking_price::text, 'none') from public.deal where id = 'bb000000-0000-0000-0000-0000000000d1'),
  'call back Monday/none', 'setting who brought the deal changes nothing else on it');

select tests.login_as('bb_member');
select lives_ok(
  $$ select pg_temp.set_brought_by('{"broker_contact_id": null}') $$,
  'a member clears who brought the deal');
select lives_ok(
  $$ select pg_temp.set_brought_by('{"broker_contact_id": "bb000000-0000-0000-0000-0000000000c2"}') $$,
  'a member sets who brought the deal');
select is(pg_temp.brought_by(), 'bb000000-0000-0000-0000-0000000000c2'::uuid, 'the member''s pick is on the deal');

select tests.login_as('bb_counsel');
select throws_ok(
  $$ select pg_temp.set_brought_by('{"broker_contact_id": null}') $$,
  '42501', null, 'in-house counsel cannot set who brought the deal');
select tests.login_as('bb_viewer');
select throws_ok(
  $$ select pg_temp.set_brought_by('{"broker_contact_id": null}') $$,
  '42501', null, 'a viewer cannot set who brought the deal');

select tests.login_as('bb_rival');
select public.append_deal_event('bb000000-0000-0000-0000-0000000000d3', 'deal',
  'bb000000-0000-0000-0000-0000000000d3', 'deal.created',
  jsonb_build_object('account_id', tests.account_id('bb-rival'),
    'firm_id', tests.create_firm(tests.account_id('bb-rival')), 'description', 'Rival deal'));
select public.append_deal_event('bb000000-0000-0000-0000-0000000000d3', 'deal',
  'bb000000-0000-0000-0000-0000000000d1', 'deal.brought_by_set', '{"broker_contact_id": null}');
select tests.login_as('bb_owner');
select is(pg_temp.brought_by(), 'bb000000-0000-0000-0000-0000000000c2'::uuid,
  'another team cannot clear it through an event on its own deal');

select tests.login_as_service_role();
select public.replay_deal('bb000000-0000-0000-0000-0000000000d1');
select is(pg_temp.brought_by(), 'bb000000-0000-0000-0000-0000000000c2'::uuid,
  'replay ends on the contact picked last');

select public.append_deal_event('bb000000-0000-0000-0000-0000000000d2', 'deal',
  'bb000000-0000-0000-0000-0000000000d2', 'deal.created',
  jsonb_build_object('account_id', tests.account_id('bb-team'),
    'firm_id', tests.create_firm(tests.account_id('bb-team')), 'description', 'Florist',
    'broker_contact_id', 'bb000000-0000-0000-0000-0000000000c2'), null, 'service');
delete from public.contact where id = 'bb000000-0000-0000-0000-0000000000c2';

select lives_ok(
  $$ select public.replay_deal('bb000000-0000-0000-0000-0000000000d1') $$,
  'a deal whose brought by contact was deleted later replays');
select is(pg_temp.brought_by(), null, 'replay leaves brought by empty for a deleted contact');
select lives_ok(
  $$ select public.replay_deal('bb000000-0000-0000-0000-0000000000d2') $$,
  'a deal created with a contact that was deleted later replays');
select is(
  (select broker_contact_id from public.deal where id = 'bb000000-0000-0000-0000-0000000000d2'),
  null, 'replay leaves brought by empty for a deleted contact the deal was created with');

select * from finish();
rollback;
