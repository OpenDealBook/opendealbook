import type { ReactNode } from 'react';

import Link from 'next/link';

import { plainDate } from '@odb/shared/utils';
import type { Enums } from '@odb/supabase';
import { ROLE_LABELS } from '@odb/team-accounts/role-labels';
import { Badge } from '@odb/ui/badge';
import { MissingValue } from '@odb/ui/figure-value';
import { PageHeader } from '@odb/ui/page-header';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@odb/ui/table';

const SIDE_LABELS: Record<Enums<'deal_side'>, string> = {
  buyer: 'Buyer',
  seller: 'Seller',
  lender: 'Lender',
};

function keepInTouchLabel(keepInTouch: boolean | null) {
  if (keepInTouch === null) {
    return 'Not set';
  }

  return keepInTouch ? 'On' : 'Off';
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={'flex flex-col gap-0.5'}>
      <dt className={'text-muted-foreground text-sm'}>{label}</dt>
      <dd className={'text-sm break-words'}>
        {children ?? <MissingValue label={'Not set'} />}
      </dd>
    </div>
  );
}

export function ContactProfile({
  teamPath,
  contact,
  relationship,
  ownerName,
  deals,
}: {
  teamPath: string;
  contact: {
    name: string | null;
    email: string | null;
    phone: string | null;
    company: string | null;
  };
  relationship: {
    follow_up_on: string | null;
    is_broker: boolean;
    keep_in_touch: boolean | null;
  };
  ownerName: string;
  deals: {
    id: string;
    name: string;
    role: Enums<'deal_person_role'>;
    side: Enums<'deal_side'>;
    resolution: string | null;
    archived_at: string | null;
  }[];
}) {
  const isBroker =
    relationship.is_broker || deals.some((deal) => deal.role === 'broker');

  return (
    <main className={'flex flex-col gap-6 p-8'}>
      <PageHeader title={contact.name ?? contact.email} />
      <dl className={'grid grid-cols-2 gap-x-8 gap-y-4 lg:grid-cols-4'}>
        <Fact label={'Email'}>{contact.email}</Fact>
        <Fact label={'Phone'}>{contact.phone}</Fact>
        <Fact label={'Company'}>{contact.company}</Fact>
        <Fact label={'Broker'}>{isBroker ? 'Yes' : 'No'}</Fact>
        <Fact label={'Owner'}>{ownerName}</Fact>
        <Fact label={'Follow-up date'}>
          {relationship.follow_up_on && plainDate(relationship.follow_up_on)}
        </Fact>
        <Fact label={'Keep in touch'}>
          {keepInTouchLabel(relationship.keep_in_touch)}
        </Fact>
      </dl>
      <section className={'flex flex-col gap-3'}>
        <h2 className={'text-lg font-semibold'}>Deals</h2>
        {deals.length === 0 ? (
          <p className={'text-muted-foreground text-sm'}>Not on any deals</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Deal</TableHead>
                <TableHead>Role</TableHead>
                <TableHead>Side</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {deals.map((deal) => (
                <TableRow key={deal.id}>
                  <TableCell>
                    <div className={'flex flex-wrap items-center gap-2'}>
                      <Link
                        href={`${teamPath}/deals/${deal.id}`}
                        className={'font-medium hover:underline'}
                      >
                        {deal.name}
                      </Link>
                      {deal.resolution ? (
                        <Badge variant={'outline'}>
                          {deal.resolution === 'won' ? 'Won' : 'Lost'}
                        </Badge>
                      ) : null}
                      {deal.archived_at ? (
                        <Badge variant={'outline'}>Archived</Badge>
                      ) : null}
                    </div>
                  </TableCell>
                  <TableCell>{ROLE_LABELS[deal.role]}</TableCell>
                  <TableCell>{SIDE_LABELS[deal.side]}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>
    </main>
  );
}
