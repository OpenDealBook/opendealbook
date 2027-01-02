// @vitest-environment jsdom
import { act } from 'react';

import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const server = vi.hoisted(() => ({
  create: vi.fn(),
  search: vi.fn(),
  push: vi.fn(),
}));

vi.mock('@odb/deals/server', () => ({
  createDeal: server.create,
  searchContacts: server.search,
}));
vi.mock('@odb/deals/shared', () => ({}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: server.push, refresh: () => {} }),
}));

import { NewDealForm } from './new-deal-form';

let container: HTMLDivElement;
let root: Root;

function searchBox() {
  return container.querySelector<HTMLInputElement>(
    'input[aria-label="Search contacts"]',
  )!;
}

async function pickAnn() {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    'value',
  )!.set!;

  act(() => {
    setter.call(searchBox(), 'ann');
    searchBox().dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(() => vi.runAllTimersAsync());
  await click('Choose Ann Attorney');
}

async function click(label: string) {
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
      .click(),
  );
}

async function createdDeal() {
  await act(async () => {
    container
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });

  return server.create.mock.calls[0]![0];
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  server.create.mockReset().mockResolvedValue({ ok: true, value: 'deal-1' });
  server.search.mockResolvedValue({
    contacts: [{ id: 'c-1', name: 'Ann Attorney', email: null, company: null }],
    canAdd: false,
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root.render(
      <NewDealForm
        accountId={'team-1'}
        detailBasePath={'/home/team/deals'}
        industries={[]}
        existingBusinessNames={[]}
      />,
    ),
  );
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe('NewDealForm brought by', () => {
  it('creates the deal without it when nobody is picked', async () => {
    expect((await createdDeal()).broker_contact_id).toBeUndefined();
    expect(server.push).toHaveBeenCalledWith('/home/team/deals/deal-1');
  });

  it('creates the deal with the picked contact', async () => {
    await pickAnn();

    expect(container.textContent).toContain('Ann Attorney');
    expect((await createdDeal()).broker_contact_id).toBe('c-1');
  });

  it('creates the deal without a contact that was picked and cleared', async () => {
    await pickAnn();
    await click('Clear who brought the deal');

    expect((await createdDeal()).broker_contact_id).toBeUndefined();
  });

  it('does not create the deal when Enter is pressed in the search box', () => {
    const enter = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      searchBox().dispatchEvent(enter);
    });

    expect(enter.defaultPrevented).toBe(true);
  });
});
