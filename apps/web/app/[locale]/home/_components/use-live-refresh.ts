'use client';

import { useEffect, useState, useTransition } from 'react';

import { useRouter } from 'next/navigation';

import type { Database } from '@odb/supabase';
import { useSupabase } from '@odb/supabase/hooks';

type Tables = Database['public']['Tables'];

interface Watch<Table extends keyof Tables & string> {
  table: Table;
  column: keyof Tables[Table]['Row'] & string;
  value: string;
}

export function useLiveRefresh<Table extends keyof Tables & string>(
  table: Table,
  column: Watch<Table>['column'],
  value: string,
) {
  const client = useSupabase();
  const router = useRouter();
  const [stale, setStale] = useState(false);
  const [refreshing, startRefresh] = useTransition();

  // Refreshes overlap and the newest replaces the pending page, so events that
  // arrive faster than a refresh finishes would keep the old page up until they
  // stop. router.refresh() returns nothing to await; the transition's pending
  // flag is what says it has settled.
  useEffect(() => {
    if (stale && !refreshing) {
      // oxlint-disable-next-line react/set-state-in-effect -- only a render reports that a refresh settled, so the owed one starts here
      setStale(false);
      startRefresh(() => router.refresh());
    }
  }, [router, stale, refreshing]);

  useEffect(() => {
    const filter = `${column}=eq.${value}`;
    const markStale = () => setStale(true);
    // A channel carries the token it joined with; joining before the session
    // is read joins as anon, and RLS then delivers nothing.
    const channel = client.realtime
      .setAuth()
      .then(() =>
        client
          .channel(`${table}:${filter}:${crypto.randomUUID()}`)
          .on(
            'postgres_changes',
            { event: 'INSERT', schema: 'public', table, filter },
            markStale,
          )
          .on(
            'postgres_changes',
            { event: 'UPDATE', schema: 'public', table, filter },
            markStale,
          )
          .subscribe(),
      );

    return () => {
      void channel.then((joined) => client.removeChannel(joined));
    };
  }, [client, table, column, value]);
}

export function LiveRefresh<Table extends keyof Tables & string>({
  table,
  column,
  value,
}: Watch<Table>) {
  useLiveRefresh(table, column, value);

  return null;
}
