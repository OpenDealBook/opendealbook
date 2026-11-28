-- The team records when a check's follow-up went to the seller, so the offer
-- to ask the seller stays hidden for everyone on the team.
alter table public.seller_answer_check add column follow_up_sent_at timestamptz;

-- Marking again keeps when it was first sent. The permission check comes
-- before the row lock, so an outsider never waits on a check they cannot see.
-- A locked team is refused here, not only by the table's lock trigger, since
-- marking again writes no row for that trigger to see.
create or replace function public.mark_seller_answer_check_follow_up_sent(p_check_id uuid)
  returns void
  language plpgsql security definer
  set search_path = '' as $$
declare
  v_deal_id uuid;
  v_account_id uuid;
  v_check public.seller_answer_check;
begin
  select c.deal_id, c.account_id into v_deal_id, v_account_id
  from public.seller_answer_check c where c.id = p_check_id;
  if not public.has_deal_permission(v_deal_id, 'deals.work') then
    raise exception 'only someone who works the deal marks a follow-up sent' using errcode = 'insufficient_privilege';
  end if;
  if odb.team_locked(v_account_id) and public.has_role_on_account(v_account_id) then
    raise exception 'team is read-only' using errcode = 'insufficient_privilege';
  end if;
  select * into v_check from public.seller_answer_check where id = p_check_id for update;
  if v_check.status <> 'checked' or v_check.follow_up is null then
    raise exception 'only a checked answer''s follow-up is marked sent' using errcode = 'ODB05';
  end if;
  update public.seller_answer_check set follow_up_sent_at = now()
  where id = p_check_id and follow_up_sent_at is null;
end;
$$;

revoke all on function public.mark_seller_answer_check_follow_up_sent(uuid) from public, anon, service_role;
grant execute on function public.mark_seller_answer_check_follow_up_sent(uuid) to authenticated;

-- Buyer's counsel see results only: not the team's drafted follow-up, nor
-- whether it was sent.
drop function public.buyer_counsel_seller_answer_checks(uuid);

create or replace function public.buyer_counsel_seller_answer_checks(deal_id uuid)
  returns table (
    id uuid,
    question_id uuid,
    message_id uuid,
    status public.seller_answer_check_status,
    failure_reason public.ai_run_failure_reason,
    overall public.seller_answer_check_overall,
    findings jsonb,
    created_at timestamptz,
    finished_at timestamptz,
    stale boolean
  )
  language sql stable security definer
  set search_path = '' as $$
  with readable as (
    select d.id from public.buyer_counsel_documents(buyer_counsel_seller_answer_checks.deal_id) d
  )
  select c.id, c.question_id, c.message_id, c.status, c.failure_reason, c.overall,
         (
           select coalesce(jsonb_agg(f.finding || jsonb_build_object('citations', coalesce((
             select jsonb_agg(ct.citation order by ct.n)
             from jsonb_array_elements(f.finding -> 'citations') with ordinality as ct(citation, n)
             where (ct.citation ->> 'documentId')::uuid in (select r.id from readable r)
           ), '[]'::jsonb)) order by f.n), '[]'::jsonb)
           from jsonb_array_elements(c.findings) with ordinality as f(finding, n)
         ),
         c.created_at, c.finished_at,
         public.seller_answer_check_is_stale(c)
  from public.seller_answer_check c
  where c.deal_id = buyer_counsel_seller_answer_checks.deal_id
    and public.is_deal_counsel(buyer_counsel_seller_answer_checks.deal_id, 'buyer')
  order by c.created_at desc, c.id;
$$;

revoke all on function public.buyer_counsel_seller_answer_checks(uuid) from public, anon, service_role;
grant execute on function public.buyer_counsel_seller_answer_checks(uuid) to authenticated;
