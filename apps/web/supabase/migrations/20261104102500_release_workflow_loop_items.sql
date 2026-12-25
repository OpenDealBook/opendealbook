-- Locks the run before its step, the order a cancel locks them.
create or replace function public.grant_workflow_loop_items(
  p_step_run_id uuid,
  p_root_node_id text,
  p_items jsonb,
  p_context jsonb
) returns jsonb
  language plpgsql security definer
  set search_path = '' as $$
declare
  v_step public.workflow_step_run;
  v_run public.workflow_run;
  v_unit public.workflow_loop_saved_work;
  v_left int;
  v_total int := 0;
  v_saved int := 0;
  v_count int;
  v_granted jsonb;
  v_own jsonb := '[]'::jsonb;
  v_carried jsonb := '[]'::jsonb;
  v_resumes jsonb := '[]'::jsonb;
  v_output jsonb;
begin
  select r.* into v_run
  from public.workflow_run r
  join public.workflow_step_run s on s.run_id = r.id
  where s.id = p_step_run_id
  for update of r;
  select * into v_step from public.workflow_step_run where id = p_step_run_id for update;
  if v_step.status = 'succeeded' then
    return v_step.output;
  end if;
  if v_step.status <> 'running' then
    return null;
  end if;
  v_left := 500 - v_run.loop_items_processed;

  if p_root_node_id = v_step.node_id then
    for v_unit in
      select w.* from public.workflow_loop_saved_work w
      join public.workflow_run saver on saver.id = w.saved_by_run_id
      where w.workflow_id = v_run.workflow_id
        and w.root_node_id = p_root_node_id
        and w.claimed_by_run_id is null
        and saver.version_id = v_run.version_id
      order by w.created_at
      for update of w
    loop
      update public.workflow_loop_saved_work set claimed_by_run_id = v_run.id where id = v_unit.id;
      v_count := jsonb_array_length(v_unit.items);
      v_total := v_total + v_count;
      v_granted := odb.jsonb_array_slice(v_unit.items, 0, v_left);
      v_left := v_left - jsonb_array_length(v_granted);
      if jsonb_array_length(v_granted) < v_count then
        v_saved := v_saved + v_count - jsonb_array_length(v_granted);
        insert into public.workflow_loop_saved_work
          (account_id, workflow_id, root_node_id, node_id, items, context, saved_by_run_id)
        values (v_run.account_id, v_run.workflow_id, p_root_node_id, v_unit.node_id,
          odb.jsonb_array_slice(v_unit.items, jsonb_array_length(v_granted), v_count),
          v_unit.context, v_run.id);
      end if;
      if jsonb_array_length(v_granted) > 0 then
        if v_unit.node_id = v_step.node_id then
          v_own := v_own || v_granted;
          v_carried := v_carried || jsonb_build_array(jsonb_build_object(
            'items', v_granted, 'context', v_unit.context));
        else
          v_resumes := v_resumes || jsonb_build_array(jsonb_build_object(
            'nodeId', v_unit.node_id, 'items', v_granted, 'context', v_unit.context,
            'complete', jsonb_array_length(v_granted) = v_count));
        end if;
      end if;
    end loop;
  end if;

  v_count := jsonb_array_length(p_items);
  v_total := v_total + v_count;
  v_granted := odb.jsonb_array_slice(p_items, 0, v_left);
  v_left := v_left - jsonb_array_length(v_granted);
  v_own := v_own || v_granted;
  if jsonb_array_length(v_granted) < v_count then
    v_saved := v_saved + v_count - jsonb_array_length(v_granted);
    insert into public.workflow_loop_saved_work
      (account_id, workflow_id, root_node_id, node_id, items, context, saved_by_run_id)
    values (v_run.account_id, v_run.workflow_id, p_root_node_id, v_step.node_id,
      odb.jsonb_array_slice(p_items, jsonb_array_length(v_granted), v_count),
      p_context, v_run.id);
  end if;

  update public.workflow_run
  set loop_items_processed = 500 - v_left, loop_items_total = loop_items_total + v_total
  where id = v_run.id;

  v_output := jsonb_build_object(
    'items', v_own,
    'processed', jsonb_array_length(v_own),
    'total', v_total,
    'saved', v_saved,
    'carried', v_carried,
    'resumes', v_resumes,
    'released', '[]'::jsonb
  );
  update public.workflow_step_run
  set status = 'succeeded', output = v_output, finished_at = now()
  where id = p_step_run_id;

  return v_output;
end;
$$;

-- Saves the carried-over items a run will not reach, so the next run claims
-- them, and takes them off what the run processed. Each item path is released
-- once, however often the release is retried. If the root step's data is
-- already pruned, items not yet released are lost.
create or replace function public.release_workflow_loop_items(
  p_run_id uuid,
  p_root_node_id text,
  p_units jsonb
) returns void
  language plpgsql security definer
  set search_path = '' as $$
declare
  v_run public.workflow_run;
  v_step_id uuid;
  v_output jsonb;
  v_released jsonb not null := '[]';
  v_paths jsonb;
begin
  if exists (
    select from jsonb_array_elements(p_units) as unit,
      jsonb_array_elements(unit -> 'items') as entry
    where jsonb_typeof(entry -> 'path') is distinct from 'string'
  ) then
    raise exception 'every released loop item needs a text path' using errcode = '22023';
  end if;
  select * into v_run from public.workflow_run where id = p_run_id for update;
  select id, output into strict v_step_id, v_output
  from public.workflow_step_run
  where idempotency_key = p_run_id || ':' || p_root_node_id || ':0'
  for update;
  if v_output is null then
    return;
  end if;
  v_released := v_output -> 'released';

  with pending as (
    select
      unit.position,
      unit.value ->> 'nodeId' as node_id,
      unit.value -> 'context' as context,
      jsonb_agg(entry.value -> 'item' order by entry.position) as items,
      jsonb_agg(entry.value -> 'path') as paths
    from jsonb_array_elements(p_units) with ordinality as unit(value, position),
      jsonb_array_elements(unit.value -> 'items') with ordinality as entry(value, position)
    where not v_released ? (entry.value ->> 'path')
    group by unit.position, unit.value
  ), saved as (
    insert into public.workflow_loop_saved_work
      (account_id, workflow_id, root_node_id, node_id, items, context, saved_by_run_id)
    select v_run.account_id, v_run.workflow_id, p_root_node_id, node_id, items, context, v_run.id
    from pending
    order by position
  )
  select coalesce(jsonb_agg(path), '[]'::jsonb) into v_paths
  from pending, jsonb_array_elements(paths) as path;

  update public.workflow_run
  set loop_items_processed = loop_items_processed - jsonb_array_length(v_paths)
  where id = v_run.id;
  update public.workflow_step_run
  set output = jsonb_set(output, '{released}', v_released || v_paths)
  where id = v_step_id;
end;
$$;

revoke all on function public.release_workflow_loop_items(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.release_workflow_loop_items(uuid, text, jsonb) to service_role;
