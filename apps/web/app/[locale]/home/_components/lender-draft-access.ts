import type { SupabaseClient } from '@supabase/supabase-js';

import type { Database } from '@odb/supabase';
import { dealAiScope, resolveScopedTeamAi } from '@odb/workflows/team-ai';

export async function canDraftReplies(
  client: SupabaseClient<Database>,
  dealId: string,
): Promise<boolean> {
  const scope = await dealAiScope(client, dealId, 'deals.work');
  if (typeof scope === 'string') {
    return false;
  }
  const [{ data: locked }, ai] = await Promise.all([
    client
      .rpc('is_account_locked', { target_account_id: scope.accountId })
      .throwOnError(),
    resolveScopedTeamAi(scope, 'chat'),
  ]);
  return !locked && ai !== null;
}
