import Link from 'next/link';

import { Button } from '@odb/ui/button';
import { MissingValue } from '@odb/ui/figure-value';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@odb/ui/table';

export function BrokersTable({
  teamPath,
  brokers,
  total,
  page,
  pageSize,
}: {
  teamPath: string;
  brokers: {
    id: string;
    name: string | null;
    email: string | null;
    phone: string | null;
    company: string | null;
  }[];
  total: number;
  page: number;
  pageSize: number;
}) {
  if (total === 0) {
    return <p className={'text-muted-foreground text-sm'}>No brokers yet</p>;
  }

  const first = (page - 1) * pageSize + 1;
  const last = Math.min(page * pageSize, total);
  const blank = <MissingValue label={'Not set'} />;

  return (
    <div className={'flex flex-col gap-4'}>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Name</TableHead>
            <TableHead>Company</TableHead>
            <TableHead>Email</TableHead>
            <TableHead>Phone</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {brokers.map((broker) => (
            <TableRow key={broker.id} className={'relative'}>
              <TableCell>
                <Link
                  href={`${teamPath}/contacts/${broker.id}`}
                  className={'font-medium after:absolute after:inset-0'}
                >
                  {broker.name ?? broker.email}
                </Link>
              </TableCell>
              <TableCell>{broker.company ?? blank}</TableCell>
              <TableCell>{broker.email ?? blank}</TableCell>
              <TableCell>{broker.phone ?? blank}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <nav
        aria-label={'Pages'}
        className={'flex flex-wrap items-center justify-between gap-2'}
      >
        <p className={'text-muted-foreground text-sm'}>
          Showing {first} to {last} of {total} brokers
        </p>
        <div className={'flex gap-2'}>
          {page > 1 ? (
            <Button asChild variant={'outline'} size={'sm'}>
              <Link href={`${teamPath}/brokers?page=${page - 1}`}>
                Previous page
              </Link>
            </Button>
          ) : null}
          {last < total ? (
            <Button asChild variant={'outline'} size={'sm'}>
              <Link href={`${teamPath}/brokers?page=${page + 1}`}>
                Next page
              </Link>
            </Button>
          ) : null}
        </div>
      </nav>
    </div>
  );
}
