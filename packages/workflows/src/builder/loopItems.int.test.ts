import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { withHeldTransaction } from '@odb/supabase/test-support/two-sessions';

import {
  provisionAccount,
  type IntegrationAccount,
} from '../../test-support/integration-harness';
import {
  insertRun,
  loopItemCounts,
  publishVersion,
  saveLoopWork,
  type WorkflowSetup,
} from '../../test-support/workflow-runs';
import { executeWorkflowStep, releaseLoopItems } from './activities';
import type { WorkflowGraph } from './graph';

const DB_URL =
  process.env.SUPABASE_DB_URL ??
  'postgresql://postgres:postgres@127.0.0.1:54322/postgres';

const loopNode = {
  id: 'items',
  type: 'loop' as const,
  config: { items: ['own'] },
};
const graph: WorkflowGraph = {
  nodes: [{ id: 'start', type: 'manual_trigger', config: {} }, loopNode],
  edges: [{ id: 'start-items', sourceNodeId: 'start', targetNodeId: 'items' }],
};
const context = { input: {}, steps: { start: {} } };

let owner: IntegrationAccount;
let setup: WorkflowSetup;
let versionId: string;

beforeEach(async () => {
  owner = await provisionAccount();
  const { data: workflow } = await owner.admin
    .from('workflow')
    .insert({ account_id: owner.accountId, name: 'Pipeline review reminder' })
    .select('id')
    .single()
    .throwOnError();
  setup = {
    admin: owner.admin,
    teamId: owner.accountId,
    workflowId: workflow.id,
  };
  versionId = await publishVersion(setup, graph, owner.userId);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await owner.admin
    .from('workflow_run')
    .delete()
    .eq('account_id', setup.teamId)
    .throwOnError();
  await owner.cleanup();
});

const startRun = (): Promise<string> => insertRun(setup, versionId);

async function saveItems(items: string[]): Promise<void> {
  await saveLoopWork(setup, {
    rootNodeId: 'items',
    nodeId: 'items',
    items,
    context,
    savedByRunId: await startRun(),
  });
}

async function runLoopStep(runId: string): Promise<unknown> {
  const result = await executeWorkflowStep({
    runId,
    accountId: setup.teamId,
    node: loopNode,
    iterationPath: [],
    ...context,
  });
  return result.kind === 'succeeded' ? result.loop!.items : result.kind;
}

const releaseOf = (
  runId: string,
  items: { item: string; path: string }[],
): Parameters<typeof releaseLoopItems>[0] => ({
  runId,
  rootNodeId: 'items',
  units: [{ nodeId: 'items', context, items }],
});

it('saves released items once when a release loses its response and is retried', async () => {
  await saveItems(['s1', 's2', 's3']);
  const runId = await startRun();
  expect(await runLoopStep(runId)).toEqual(['s1', 's2', 's3', 'own']);
  await releaseLoopItems(releaseOf(runId, [{ item: 's1', path: '0' }]));
  const unreached = releaseOf(runId, [
    { item: 's1', path: '0' },
    { item: 's2', path: '1' },
    { item: 's3', path: '2' },
  ]);
  const send = globalThis.fetch;
  let writes = 0;
  vi.stubGlobal('fetch', async (...request: Parameters<typeof fetch>) => {
    const response = await send(...request);
    if (request[1]?.method === 'POST') {
      writes += 1;
      throw new Error('connection reset');
    }
    return response;
  });

  await expect(releaseLoopItems(unreached)).rejects.toThrow('connection reset');
  vi.unstubAllGlobals();
  await releaseLoopItems(unreached);

  expect(writes).toBe(1);
  expect(await runLoopStep(await startRun())).toEqual([
    's1',
    's2',
    's3',
    'own',
  ]);
});

it('saves released items once when a retry overlaps the first attempt', async () => {
  await saveItems(['s1', 's2']);
  const runId = await startRun();
  await runLoopStep(runId);
  const unreached = releaseOf(runId, [
    { item: 's1', path: '0' },
    { item: 's2', path: '1' },
  ]);

  await withHeldTransaction({
    connectionString: DB_URL,
    hold: {
      text: 'select 1 from public.workflow_run where id = $1 for update',
      values: [runId],
    },
    waiterQueryContains: 'release_workflow_loop_items',
    work: () =>
      Promise.all([releaseLoopItems(unreached), releaseLoopItems(unreached)]),
  });

  expect(await runLoopStep(await startRun())).toEqual(['s1', 's2', 'own']);
});

it('takes released items off the processed count once and leaves the total', async () => {
  await saveItems(['s1', 's2']);
  const runId = await startRun();
  await runLoopStep(runId);
  const unreached = releaseOf(runId, [{ item: 's2', path: '1' }]);

  await releaseLoopItems(unreached);
  await releaseLoopItems(unreached);

  expect(await loopItemCounts(owner.admin, runId)).toEqual({
    loop_items_processed: 2,
    loop_items_total: 3,
  });
});

it('cancels a run while its loop step claims items', async () => {
  const runId = await startRun();
  await owner.admin
    .from('workflow_step_run')
    .insert({
      account_id: setup.teamId,
      run_id: runId,
      node_id: 'items',
      idempotency_key: `${runId}:items:0`,
    })
    .throwOnError();
  const cancelWaiting = 'UPDATE "public"."workflow_run"';

  await withHeldTransaction({
    connectionString: DB_URL,
    hold: {
      text: 'select 1 from public.workflow_run where id = $1 for update',
      values: [runId],
    },
    waiterQueryContains: 'grant_workflow_loop_items',
    work: async () => {
      const { data: step } = await owner.admin
        .from('workflow_step_run')
        .select('id')
        .eq('run_id', runId)
        .single()
        .throwOnError();
      const cancel = owner.admin
        .from('workflow_run')
        .update({ status: 'cancelled', finished_at: new Date().toISOString() })
        .eq('id', runId)
        .throwOnError()
        .then(() => undefined);
      await withHeldTransaction({
        connectionString: DB_URL,
        hold: { text: 'select 1' },
        waiterQueryContains: cancelWaiting,
        work: async () => {},
      });
      const grant = owner.admin.rpc('grant_workflow_loop_items', {
        p_step_run_id: step.id,
        p_root_node_id: 'items',
        p_items: ['own'],
        p_context: context,
      });
      const [, { data, error }] = await Promise.all([cancel, grant]);
      expect(error).toBeNull();
      expect(data).toBeNull();
    },
  });

  const { data: run } = await owner.admin
    .from('workflow_run')
    .select('status')
    .eq('id', runId)
    .single()
    .throwOnError();
  expect(run.status).toBe('cancelled');
});
