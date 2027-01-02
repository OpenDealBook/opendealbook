// @vitest-environment jsdom
import { act } from 'react';

import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const server = vi.hoisted(() => ({
  set: vi.fn(),
  search: vi.fn(),
  add: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock('@odb/deals/server', () => ({
  setDealBroughtBy: server.set,
  searchContacts: server.search,
  addContact: server.add,
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: server.refresh }),
}));

import { type ContactOption, DealBroughtBy } from './deal-brought-by';

const ann: ContactOption = {
  id: 'c-1',
  name: 'Ann Attorney',
  email: 'ann@law.test',
  company: 'Law Partners',
};
const nameless: ContactOption = {
  id: 'c-2',
  name: null,
  email: 'found@lookup.test',
  company: null,
};

let container: HTMLDivElement;
let root: Root;

function render(broughtBy: ContactOption | null, canEdit = true) {
  act(() =>
    root.render(
      <DealBroughtBy
        accountId={'team-1'}
        dealId={'deal-1'}
        broughtBy={broughtBy}
        canEdit={canEdit}
      />,
    ),
  );
}

function searchBox() {
  return container.querySelector<HTMLInputElement>(
    'input[aria-label="Search contacts"]',
  );
}

function foundBy(contacts: ContactOption[], canAdd = false) {
  return { contacts, canAdd };
}

function type(text: string, input = searchBox()!) {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    'value',
  )!.set!;

  act(() => {
    setter.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function search(text: string) {
  type(text);
  await act(() => vi.runAllTimersAsync());
}

function button(label: string) {
  return container.querySelector<HTMLButtonElement>(
    `button[aria-label="${label}"]`,
  );
}

function field(label: string) {
  return container.querySelector<HTMLInputElement>(
    `input[aria-label="${label}"]`,
  )!;
}

async function click(label: string) {
  await act(async () => button(label)!.click());
}

function savesAndRefreshes(saved: ContactOption | null) {
  server.set.mockResolvedValue({ ok: true, value: undefined });
  server.refresh.mockImplementation(() => render(saved));
}

beforeEach(() => {
  for (const mock of Object.values(server)) {
    mock.mockReset();
  }
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe('DealBroughtBy', () => {
  it('finds contacts with name, company and email, and saves the picked one', async () => {
    server.search.mockResolvedValue(foundBy([ann, nameless]));
    savesAndRefreshes(ann);
    render(null);
    expect(container.textContent).toContain('Not set');

    await search('a');

    const found = [...container.querySelectorAll('li')].map(
      (item) => item.textContent,
    );
    expect(found[0]).toContain('Ann Attorney');
    expect(found[0]).toContain('Law Partners · ann@law.test');
    expect(found[1]).toContain('found@lookup.test');

    await click('Choose Ann Attorney');

    expect(server.set).toHaveBeenCalledWith({
      deal_id: 'deal-1',
      contact_id: 'c-1',
    });
    expect(container.textContent).toContain('Ann Attorney');
    expect(container.textContent).not.toContain('Not set');
    expect(searchBox()!.value).toBe('');
    expect(container.querySelectorAll('li')).toHaveLength(0);
  });

  it('shows the results of the latest search when an earlier one answers last', async () => {
    let answerFirst!: (found: ReturnType<typeof foundBy>) => void;
    server.search
      .mockReturnValueOnce(
        new Promise((resolve) => {
          answerFirst = resolve;
        }),
      )
      .mockResolvedValueOnce(foundBy([ann]));
    render(null);

    await search('f');
    await search('an');
    await act(async () => answerFirst(foundBy([nameless])));

    expect(button('Choose Ann Attorney')).not.toBeNull();
    expect(button('Choose found@lookup.test')).toBeNull();
  });

  it('says when no contact matches', async () => {
    server.search.mockResolvedValue(foundBy([]));
    render(null);

    await search('zzz');

    expect(container.textContent).toContain('No contacts found');
  });

  it('adds a new contact and sets it as who brought the deal', async () => {
    const nia = { ...ann, id: 'c-3', name: 'Nia New' };
    server.search.mockResolvedValue(foundBy([], true));
    server.add.mockResolvedValue({ ok: true, value: nia });
    savesAndRefreshes(nia);
    render(null);

    await search('Nia');
    await click('Add new contact');
    expect(field('New contact name').value).toBe('Nia');
    type('Nia New', field('New contact name'));
    type('New Co', field('New contact company'));
    type('nia@new.test', field('New contact email'));
    type('555-0101', field('New contact phone'));
    await click('Save new contact');

    expect(server.add).toHaveBeenCalledWith({
      account_id: 'team-1',
      name: 'Nia New',
      company: 'New Co',
      email: 'nia@new.test',
      phone: '555-0101',
    });
    expect(server.set).toHaveBeenCalledWith({
      deal_id: 'deal-1',
      contact_id: 'c-3',
    });
    expect(container.textContent).toContain('Nia New');
    expect(button('Save new contact')).toBeNull();
  });

  it('keeps the new contact form open and says why it was refused', async () => {
    server.search.mockResolvedValue(foundBy([], true));
    server.add.mockResolvedValue({
      ok: false,
      refusal: 'Give the contact a name.',
    });
    render(null);

    await search('Nia');
    await click('Add new contact');
    await click('Save new contact');

    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'Give the contact a name.',
    );
    expect(field('New contact name').value).toBe('Nia');
    expect(server.set).not.toHaveBeenCalled();
  });

  it('offers only search to someone who may not add contacts', async () => {
    server.search.mockResolvedValue(foundBy([]));
    render(null);

    await search('Nia');

    expect(button('Add new contact')).toBeNull();
  });

  it('sets it back to not set', async () => {
    savesAndRefreshes(null);
    render(ann);

    await click('Clear who brought the deal');

    expect(server.set).toHaveBeenCalledWith({
      deal_id: 'deal-1',
      contact_id: null,
    });
    expect(container.textContent).toContain('Not set');
    expect(button('Clear who brought the deal')).toBeNull();
  });

  it('tells the person why a change was refused', async () => {
    server.set.mockResolvedValue({ ok: false, refusal: 'Ask Olive Owner.' });
    render(ann);

    await click('Clear who brought the deal');

    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'Ask Olive Owner.',
    );
    expect(container.textContent).toContain('Ann Attorney');
  });

  it.each([
    ['Ann Attorney', ann],
    ['found@lookup.test', nameless],
    ['Not set', null],
  ])(
    'shows %s without controls to someone who cannot edit',
    (shown, broughtBy) => {
      render(broughtBy, false);

      expect(container.textContent).toContain(shown);
      expect(searchBox()).toBeNull();
      expect(container.querySelector('button')).toBeNull();
    },
  );
});
