import type { SupabaseClient } from '@supabase/supabase-js';

export interface WorkflowSetup {
  admin: SupabaseClient;
  teamId: string;
  workflowId: string;
}

export async function publishVersion(
  { admin, teamId, workflowId }: WorkflowSetup,
  graph: unknown,
  publishedBy: string,
): Promise<string> {
  const { data } = await admin
    .from('workflow_version')
    .insert({
      account_id: teamId,
      workflow_id: workflowId,
      schema_version: 1,
      graph,
      published_at: new Date().toISOString(),
      published_by: publishedBy,
    })
    .select('id')
    .single()
    .throwOnError();
  return data.id;
}

export async function insertRun(
  { admin, teamId, workflowId }: WorkflowSetup,
  versionId: string,
): Promise<string> {
  const { data } = await admin
    .from('workflow_run')
    .insert({
      account_id: teamId,
      workflow_id: workflowId,
      version_id: versionId,
      trigger_kind: 'manual',
      trigger_ref: crypto.randomUUID(),
      trigger_node_id: 'start',
    })
    .select('id')
    .single()
    .throwOnError();
  return data.id;
}

export async function saveLoopWork(
  { admin, teamId, workflowId }: WorkflowSetup,
  work: {
    rootNodeId: string;
    nodeId: string;
    items: unknown[];
    context: unknown;
    savedByRunId: string;
  },
): Promise<void> {
  await admin
    .from('workflow_loop_saved_work')
    .insert({
      account_id: teamId,
      workflow_id: workflowId,
      root_node_id: work.rootNodeId,
      node_id: work.nodeId,
      items: work.items,
      context: work.context,
      saved_by_run_id: work.savedByRunId,
    })
    .throwOnError();
}

export async function loopItemCounts(admin: SupabaseClient, runId: string) {
  const { data } = await admin
    .from('workflow_run')
    .select('loop_items_processed, loop_items_total')
    .eq('id', runId)
    .single()
    .throwOnError();
  return data;
}
