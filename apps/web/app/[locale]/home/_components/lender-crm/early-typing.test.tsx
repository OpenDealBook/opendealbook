// @vitest-environment jsdom
import { act, type ReactNode } from 'react';

import { hydrateRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { CreateTeamForm } from '../../../../../../../packages/features/team-accounts/src/components/create-team-form';
import {
  fakeActions,
  fakeServer,
  field,
  press,
  settle,
  submit,
  type,
} from '../lender-test-kit';
import { CloseDeadlineForm, TermsSoughtForm } from './deal-terms';

vi.mock('next-intl', () => ({ useLocale: () => 'en-US' }));
vi.mock(
  'next/navigation',
  async () => (await import('../lender-test-kit')).navigation,
);
vi.mock(
  '../../../../../../../packages/features/team-accounts/src/server/create-team-action',
  async () =>
    (await import('../lender-test-kit')).fakeActions('createTeamAccountAction'),
);

const DEAL = '1b0f2c0e-6c0f-4f43-9c53-0d7a4c1f1a11';

const { setCloseDeadline, saveDealTermsSought } = fakeActions(
  'setCloseDeadline',
  'saveDealTermsSought',
);

let container: HTMLElement;
let root: Root;

async function hydrateAfterTyping(ui: ReactNode, typed: [string, string][]) {
  container.innerHTML = renderToString(ui);

  for (const [name, value] of typed) {
    field(name).value = value;
  }

  await act(async () => {
    root = hydrateRoot(container, ui);
  });
}

beforeEach(() => {
  fakeServer.reset();
  container = document.createElement('div');
  document.body.append(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it('saves a deadline date typed before the page was interactive', async () => {
  await hydrateAfterTyping(
    <CloseDeadlineForm
      dealId={DEAL}
      targetClose={null}
      deadline={null}
      save={setCloseDeadline}
    />,
    [['Must close by', '2027-03-15']],
  );

  await type('Why that date', 'Seller retires in March');
  await press('Save deadline');

  expect(fakeServer.inputsTo('setCloseDeadline')).toEqual([
    {
      deal_id: DEAL,
      must_close_by: '2027-03-15',
      must_close_reason: 'Seller retires in March',
    },
  ]);
});

it('saves notes typed before the page was interactive', async () => {
  await hydrateAfterTyping(
    <TermsSoughtForm
      dealId={DEAL}
      loaded={{
        source: 'saved',
        terms: {
          loan_amount: null,
          loan_type: null,
          term_years: null,
          rate_type: null,
          seller_note_amount: null,
        },
      }}
      save={saveDealTermsSought}
    />,
    [['Notes for lenders', 'Owner stays for a year']],
  );

  await type('Term (years)', '10');
  await press('Save terms');

  expect(fakeServer.inputsTo('saveDealTermsSought')).toEqual([
    expect.objectContaining({
      term_years: 10,
      notes: 'Owner stays for a year',
    }),
  ]);
});

it('submits a react-hook-form field filled before the page was interactive', async () => {
  fakeServer.values.createTeamAccountAction = { slug: 'acme' };
  await hydrateAfterTyping(<CreateTeamForm />, [['Team name', 'Acme']]);

  await submit('Team name');
  await settle();

  expect(fakeServer.inputsTo('createTeamAccountAction')).toEqual([
    { name: 'Acme' },
  ]);
});
