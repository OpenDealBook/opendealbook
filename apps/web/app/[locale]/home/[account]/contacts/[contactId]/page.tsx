import { notFound } from 'next/navigation';

import { dealDisplayName } from '@odb/deals/shared';
import { getSupabaseServerAdminClient } from '@odb/supabase/admin';
import { getSupabaseServerClient } from '@odb/supabase/server';

import { ContactProfile } from '../../../_components/contact-profile';
import { areUuids } from '../../../_components/lender-page-params';
import { loadTeamWorkspace } from '../../layout';

export default async function ContactPage({
  params,
}: {
  params: Promise<{ account: string; contactId: string }>;
}) {
  const { account, contactId } = await params;
  const { team, permissions } = await loadTeamWorkspace(account);

  if (!permissions.includes('deals.work') || !areUuids(contactId)) {
    notFound();
  }

  const { data: contact } = await getSupabaseServerClient()
    .from('contact')
    .select(
      `name, email, phone, company,
      contact_relationship!inner(owner_user_id, follow_up_on, is_broker, keep_in_touch),
      deal_contact(role, side, deal!inner(id, created_at, resolution, archived_at, firm!inner(name)))`,
    )
    .eq('id', contactId)
    .eq('account_id', team.id)
    .order('deal(created_at)', {
      referencedTable: 'deal_contact',
      ascending: false,
    })
    .maybeSingle()
    .throwOnError();

  if (!contact) {
    notFound();
  }

  // Service role: teammates cannot read each other's personal accounts, and
  // this owner comes from a contact the caller was already allowed to read.
  const { data: owner } = await getSupabaseServerAdminClient()
    .from('accounts')
    .select('name')
    .eq('is_personal_account', true)
    .eq('primary_owner_user_id', contact.contact_relationship.owner_user_id)
    .single()
    .throwOnError();

  return (
    <ContactProfile
      teamPath={`/home/${account}`}
      contact={contact}
      relationship={contact.contact_relationship}
      ownerName={owner.name}
      deals={contact.deal_contact.map(({ role, side, deal }) => ({
        id: deal.id,
        name: dealDisplayName(deal),
        role,
        side,
        resolution: deal.resolution,
        archived_at: deal.archived_at,
      }))}
    />
  );
}
