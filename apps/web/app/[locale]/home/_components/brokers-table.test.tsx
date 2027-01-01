// @vitest-environment jsdom
import type { ComponentProps } from 'react';

import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';

import { BrokersTable } from './brokers-table';

const list: ComponentProps<typeof BrokersTable> = {
  teamPath: '/home/acme',
  brokers: [
    {
      id: 'c-1',
      name: 'Bea Broker',
      email: 'bea@brokers.test',
      phone: '555-0101',
      company: 'Main Street Brokers',
    },
    {
      id: 'c-2',
      name: null,
      email: 'cal@found.test',
      phone: null,
      company: null,
    },
  ],
  total: 2,
  page: 1,
  pageSize: 50,
};

function show(change: Partial<typeof list> = {}) {
  document.body.innerHTML = renderToStaticMarkup(
    <BrokersTable {...list} {...change} />,
  );
}

function rows() {
  return [...document.querySelectorAll('tbody tr')].map((row) =>
    [...row.querySelectorAll('td')].map((cell) => cell.textContent),
  );
}

function linkTo(text: string) {
  return [...document.querySelectorAll('a')]
    .find((link) => link.textContent === text)
    ?.getAttribute('href');
}

it("lists each broker's details in a row that opens their profile", () => {
  show();

  expect(rows()[0]).toEqual([
    'Bea Broker',
    'Main Street Brokers',
    'bea@brokers.test',
    '555-0101',
  ]);
  expect(linkTo('Bea Broker')).toBe('/home/acme/contacts/c-1');
});

it('names a broker who has no name by email, and dashes their blank details', () => {
  show();

  expect(rows()[1]).toEqual(['cal@found.test', '–', 'cal@found.test', '–']);
  expect(linkTo('cal@found.test')).toBe('/home/acme/contacts/c-2');
});

it('says when there are no brokers', () => {
  show({ brokers: [], total: 0 });

  expect(document.body.textContent).toBe('No brokers yet');
});

it('links to the pages either side', () => {
  show({ page: 2, total: 120 });

  expect(document.body.textContent).toContain(
    'Showing 51 to 100 of 120 brokers',
  );
  expect(linkTo('Previous page')).toBe('/home/acme/brokers?page=1');
  expect(linkTo('Next page')).toBe('/home/acme/brokers?page=3');
});

it('offers no other page when every broker fits on one', () => {
  show();

  expect(linkTo('Previous page')).toBeUndefined();
  expect(linkTo('Next page')).toBeUndefined();
});
