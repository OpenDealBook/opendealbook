// @vitest-environment jsdom
import { act, useEffect, useLayoutEffect, useState } from 'react';

import { afterEach, expect, it, vi } from 'vitest';

import { UnsavedChangesGuard } from './calc-shared';
import { clearScreen, dialogText, show } from './lender-test-kit';

vi.mock(
  'next/navigation',
  async () => (await import('./lender-test-kit')).navigation,
);

afterEach(() => {
  clearScreen();
});

let edit: () => void;

function EditorThatClicksHomeAsSoonAsTheEditPaints(props: {
  clicked: (event: MouseEvent) => void;
}) {
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    edit = () => setDirty(true);
  }, []);

  useLayoutEffect(() => {
    if (!dirty) {
      return;
    }
    const event = new MouseEvent('click', { bubbles: true, cancelable: true });
    document.querySelector('a')!.dispatchEvent(event);
    props.clicked(event);
  }, [dirty, props]);

  return (
    <>
      <UnsavedChangesGuard dirty={dirty} />
      <a href={'/home/acme'}>Home</a>
    </>
  );
}

it('asks before following a link clicked right after the first edit, before effects run', () => {
  const clicks: MouseEvent[] = [];
  show(
    <EditorThatClicksHomeAsSoonAsTheEditPaints
      clicked={(event) => clicks.push(event)}
    />,
  );

  act(() => edit());

  expect(clicks.map((click) => click.defaultPrevented)).toEqual([true]);
  expect(dialogText()).toContain('Discard unsaved changes?');
});

let setDirty: (dirty: boolean) => void;

function Editor() {
  const [dirty, setDirtyState] = useState(false);
  useEffect(() => {
    setDirty = setDirtyState;
  }, []);

  return (
    <>
      <UnsavedChangesGuard dirty={dirty} />
      <a href={'/home/acme/financials'}>Financials</a>
    </>
  );
}

function openEditorFrom(previous: string) {
  window.history.pushState(null, '', previous);
  window.history.pushState(null, '', '/home/acme/calcs/calc-1');
  show(<Editor />);
}

// jsdom lands a traversal in two chained setImmediate steps, so two more steps
// queued after it see every traversal already started. A traversal started from
// a popstate handler needs another round; history is settled once a round passes
// with no popstate.
async function settleHistory() {
  let traversed = true;
  while (traversed) {
    traversed = false;
    const mark = () => {
      traversed = true;
    };
    window.addEventListener('popstate', mark);
    await act(
      () =>
        new Promise<void>((resolve) =>
          setImmediate(() => setImmediate(resolve)),
        ),
    );
    window.removeEventListener('popstate', mark);
  }
}

it('saving leaves history where it is, so nothing races the next navigation', async () => {
  openEditorFrom('/home/acme/deal');
  act(() => setDirty(true));
  const traversals: string[] = [];
  const record = () => traversals.push(window.location.pathname);
  window.addEventListener('popstate', record);

  act(() => setDirty(false));
  await settleHistory();
  window.removeEventListener('popstate', record);

  expect(traversals).toEqual([]);
});

it('passes the editor in one Back press when returning to it after saving and leaving', async () => {
  openEditorFrom('/home/acme/deal');
  act(() => setDirty(true));
  act(() => setDirty(false));
  await settleHistory();
  clearScreen();
  window.history.pushState(null, '', '/home/acme/financials');

  window.history.back();
  await settleHistory();
  show(<Editor />);
  window.history.back();
  await settleHistory();

  expect(window.location.pathname).toBe('/home/acme/deal');
});

it('goes back past the editor in one press after saving', async () => {
  openEditorFrom('/home/acme/deal');
  act(() => setDirty(true));
  act(() => setDirty(false));
  await settleHistory();

  window.history.back();
  await settleHistory();

  expect(window.location.pathname).toBe('/home/acme/deal');
});

it('goes Forward where asked after returning to the editor from a link followed after saving', async () => {
  openEditorFrom('/home/acme/deal');
  act(() => setDirty(true));
  act(() => setDirty(false));
  await settleHistory();
  clearScreen();
  window.history.pushState(null, '', '/home/acme/financials');
  window.history.back();
  await settleHistory();
  show(<Editor />);

  window.history.forward();
  await settleHistory();

  expect(window.location.pathname).toBe('/home/acme/financials');
});
