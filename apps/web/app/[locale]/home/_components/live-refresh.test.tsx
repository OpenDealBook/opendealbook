// @vitest-environment jsdom
import { act, startTransition, use, useState, type ReactNode } from 'react';

import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fakeRealtime } from './fake-realtime';

const refresh = vi.hoisted(() => vi.fn());
const realtime = fakeRealtime();

vi.mock('@odb/supabase/hooks', () => ({
  useSupabase: () => realtime.client,
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

import { LiveRefresh } from './use-live-refresh';

// Like Next's router, a refresh holds its transition open until the new tree
// arrives, so React keeps showing the old page meanwhile.
function RefreshablePage({
  arrivals,
  children,
}: {
  arrivals: PromiseWithResolvers<void>[];
  children: ReactNode;
}) {
  const [pendingTree, setPendingTree] = useState<Promise<void> | null>(null);
  refresh.mockImplementation(() => {
    const arrival = Promise.withResolvers<void>();
    arrivals.push(arrival);
    startTransition(() => setPendingTree(arrival.promise));
  });

  if (pendingTree) {
    use(pendingTree);
  }

  return children;
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  refresh.mockReset();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root.render(
      <LiveRefresh
        table={'seller_room_comment'}
        column={'room_id'}
        value={'room-1'}
      />,
    ),
  );
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('LiveRefresh', () => {
  it('refreshes a server-rendered page when a row it watches is posted', async () => {
    await act(() =>
      realtime.insert('seller_room_comment', {
        room_id: 'room-1',
        body: 'Check the indemnity',
      }),
    );

    expect(refresh).toHaveBeenCalled();
  });

  it('catches up on every row posted during a refresh with one more refresh', async () => {
    const arrivals: PromiseWithResolvers<void>[] = [];
    act(() =>
      root.render(
        <RefreshablePage arrivals={arrivals}>
          <LiveRefresh
            table={'seller_room_comment'}
            column={'room_id'}
            value={'room-1'}
          />
        </RefreshablePage>,
      ),
    );
    const post = (body: string) =>
      act(() =>
        realtime.insert('seller_room_comment', { room_id: 'room-1', body }),
      );

    await post('Starts the refresh');
    await post('First during it');
    await post('Second during it');
    await post('Third during it');
    expect(refresh).toHaveBeenCalledTimes(1);

    await act(async () => arrivals[0]!.resolve());
    await act(async () => arrivals[1]!.resolve());

    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('stops listening once the page leaves', async () => {
    act(() => root.unmount());

    await realtime.insert('seller_room_comment', {
      room_id: 'room-1',
      body: 'After leaving',
    });

    expect(refresh).not.toHaveBeenCalled();
    root = createRoot(container);
  });
});
