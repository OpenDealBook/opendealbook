import { notFound } from 'next/navigation';

import { getSupabaseServerClient } from '@odb/supabase/server';
import { PageHeader } from '@odb/ui/page-header';

import { BrokersTable } from '../../_components/brokers-table';
import { parseLeadParams } from '../../_components/leads-search-params';
import { loadTeamWorkspace } from '../layout';

const PAGE_SIZE = 50;

export default async function BrokersPage({
  params,
  searchParams,
}: {
  params: Promise<{ account: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { account } = await params;
  const { page } = parseLeadParams(await searchParams);
  const { team, permissions } = await loadTeamWorkspace(account);

  if (!permissions.includes('deals.work')) {
    notFound();
  }

  const { data: brokers, count } = await getSupabaseServerClient()
    .rpc('team_brokers', { account_id: team.id }, { count: 'exact' })
    .order('name')
    .order('email')
    .order('id')
    .range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1)
    .throwOnError();

  return (
    <main className={'flex flex-col gap-6 p-8'}>
      <PageHeader title={'Brokers'} />
      <BrokersTable
        teamPath={`/home/${account}`}
        brokers={brokers}
        total={count!}
        page={page}
        pageSize={PAGE_SIZE}
      />
    </main>
  );
}
