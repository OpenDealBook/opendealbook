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
      <UnsavedChangesGuard dirty={dirty} pending={false} refused={false} />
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

let save: () => void;

function EditorThatUnloadsAsSoonAsTheSavePaints(props: {
  unloaded: (event: Event) => void;
}) {
  const [dirty, setDirty] = useState(true);
  useEffect(() => {
    save = () => setDirty(false);
  }, []);

  useLayoutEffect(() => {
    if (dirty) {
      return;
    }
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    props.unloaded(event);
  }, [dirty, props]);

  return <UnsavedChangesGuard dirty={dirty} pending={false} refused={false} />;
}

it('lets the page unload right after a save, before effects run', () => {
  const unloads: Event[] = [];
  show(
    <EditorThatUnloadsAsSoonAsTheSavePaints
      unloaded={(event) => unloads.push(event)}
    />,
  );

  act(() => save());

  expect(unloads.map((unload) => unload.defaultPrevented)).toEqual([false]);
});

let editor: {
  setDirty: (dirty: boolean) => void;
  setPending: (pending: boolean) => void;
  setRefused: (refused: boolean) => void;
};

function EditorWithASaveAndItsRefresh() {
  const [dirty, setDirty] = useState(false);
  const [pending, setPending] = useState(false);
  const [refused, setRefused] = useState(false);
  useEffect(() => {
    editor = { setDirty, setPending, setRefused };
  }, []);

  return (
    <>
      <UnsavedChangesGuard dirty={dirty} pending={pending} refused={refused} />
      <a href={'/home/acme'}>Home</a>
      <a href={'#main-content'}>Skip to main content</a>
    </>
  );
}

function click(link: string) {
  act(() => {
    [...document.querySelectorAll('a')]
      .find((anchor) => anchor.textContent === link)!
      .dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true }),
      );
  });
}

function clickHome() {
  click('Home');
}

it('asks to discard once the refresh after a save ends, when edits were typed during it', () => {
  show(<EditorWithASaveAndItsRefresh />);
  act(() => editor.setDirty(true));
  act(() => editor.setPending(true));
  act(() => editor.setDirty(false));
  act(() => editor.setDirty(true));

  clickHome();
  expect(dialogText()).toContain('Saving before you leave...');

  act(() => editor.setPending(false));

  expect(dialogText()).toContain('Discard unsaved changes?');
});

it('stays without asking when the save a leave waits on is refused', () => {
  show(<EditorWithASaveAndItsRefresh />);
  act(() => editor.setDirty(true));
  act(() => editor.setPending(true));

  clickHome();
  act(() => {
    editor.setRefused(true);
    editor.setPending(false);
  });

  expect(dialogText()).toBeNull();
});

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

it('asks again for edits made after a leave that waited on a save kept the page open', async () => {
  show(<EditorWithASaveAndItsRefresh />);
  act(() => editor.setDirty(true));
  act(() => editor.setPending(true));
  act(() => editor.setDirty(false));
  click('Skip to main content');
  act(() => editor.setPending(false));
  await settle();

  act(() => editor.setDirty(true));
  click('Skip to main content');

  expect(dialogText()).toContain('Discard unsaved changes?');
});

it('keeps the edits after Discard kept the page open, and asks on the next leave', async () => {
  show(<EditorWithASaveAndItsRefresh />);
  act(() => editor.setDirty(true));
  click('Skip to main content');
  act(() => {
    [...document.querySelectorAll('button')]
      .find((button) => button.textContent === 'Discard changes')!
      .click();
  });
  await settle();

  click('Skip to main content');

  expect(dialogText()).toContain('Discard unsaved changes?');
});
