// @vitest-environment jsdom
import type { ComponentProps } from 'react';

import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';

import { ContactProfile } from './contact-profile';

type Deal = ComponentProps<typeof ContactProfile>['deals'][number];

const brennan: Deal = {
  id: 'd-1',
  name: 'Brennan Climate',
  role: 'cpa',
  side: 'seller',
  resolution: null,
  archived_at: null,
};

const bea: ComponentProps<typeof ContactProfile> = {
  teamPath: '/home/acme',
  contact: {
    name: 'Bea Contact',
    email: 'bea@main.test',
    phone: '555-0101',
    company: 'Main Street',
  },
  relationship: {
    follow_up_on: '2027-03-01',
    is_broker: false,
    keep_in_touch: null,
  },
  ownerName: 'Ada Owner',
  deals: [],
};

function show(change: Partial<typeof bea> = {}) {
  document.body.innerHTML = renderToStaticMarkup(
    <ContactProfile {...bea} {...change} />,
  );
}

function fact(label: string) {
  return [...document.querySelectorAll('dt')].find(
    (term) => term.textContent === label,
  )!.nextElementSibling!.textContent;
}

function dealRows() {
  return [...document.querySelectorAll('tbody tr')].map((row) =>
    [...row.querySelectorAll('td')].map((cell) => cell.textContent),
  );
}

it("shows the contact's details, owner and follow-up date", () => {
  show();

  expect(document.querySelector('h1')!.textContent).toBe('Bea Contact');
  expect(fact('Email')).toBe('bea@main.test');
  expect(fact('Phone')).toBe('555-0101');
  expect(fact('Company')).toBe('Main Street');
  expect(fact('Owner')).toBe('Ada Owner');
  expect(fact('Follow-up date')).toBe('Mar 1, 2027');
});

it('heads the profile with the email of a contact who has no name', () => {
  show({ contact: { ...bea.contact, name: null } });

  expect(document.querySelector('h1')!.textContent).toBe('bea@main.test');
});

it('shows a dash for each blank detail', () => {
  show({
    contact: { name: 'Bea Contact', email: null, phone: null, company: null },
    relationship: { ...bea.relationship, follow_up_on: null },
  });

  expect(
    ['Email', 'Phone', 'Company', 'Follow-up date'].map((label) => fact(label)),
  ).toEqual(['–', '–', '–', '–']);
});

it.each([
  [true, 'On'],
  [false, 'Off'],
  [null, 'Not set'],
])('shows keep in touch %s as %s', (keep_in_touch, shown) => {
  show({ relationship: { ...bea.relationship, keep_in_touch } });

  expect(fact('Keep in touch')).toBe(shown);
});

it('lists the deals the contact is on, linked, with role and side', () => {
  show({
    deals: [
      brennan,
      {
        ...brennan,
        id: 'd-2',
        name: 'Harbor',
        role: 'attorney',
        side: 'buyer',
      },
    ],
  });

  expect(dealRows()).toEqual([
    ['Brennan Climate', 'CPA', 'Seller'],
    ['Harbor', 'Attorney', 'Buyer'],
  ]);
  expect(
    [...document.querySelectorAll('tbody a')].map((link) =>
      link.getAttribute('href'),
    ),
  ).toEqual(['/home/acme/deals/d-1', '/home/acme/deals/d-2']);
});

it.each([
  ['won', null, ['Won']],
  ['lost', null, ['Lost']],
  [null, '2026-12-01T00:00:00Z', ['Archived']],
  ['won', '2026-12-01T00:00:00Z', ['Won', 'Archived']],
  [null, null, []],
])(
  'marks a deal resolved %s and archived %s with %j',
  (resolution, archived_at, marks) => {
    show({ deals: [{ ...brennan, resolution, archived_at }] });

    expect(
      [...document.querySelectorAll('[data-slot="badge"]')].map(
        (badge) => badge.textContent,
      ),
    ).toEqual(marks);
  },
);

it('says when the contact is on no deals', () => {
  show();

  expect(document.querySelector('section')!.textContent).toBe(
    'DealsNot on any deals',
  );
});

it('is not a broker without the flag or a broker role', () => {
  show({ deals: [brennan] });

  expect(fact('Broker')).toBe('No');
});

it('is a broker when flagged', () => {
  show({ relationship: { ...bea.relationship, is_broker: true } });

  expect(fact('Broker')).toBe('Yes');
});

it('is a broker when holding the broker role on any deal, closed ones included', () => {
  show({
    deals: [
      brennan,
      { ...brennan, id: 'd-2', role: 'broker', resolution: 'lost' },
    ],
  });

  expect(fact('Broker')).toBe('Yes');
});
