import { expect, it } from 'vitest';

import messages from '../../../../messages/en.json';
import { stubBootEnv } from '../../../../test-env';

stubBootEnv({});
const { teamNavigationFor } =
  await import('../../../../config/team-account-navigation.config');

function brokersLink(permissions: string[]) {
  return teamNavigationFor('acme', permissions).find(
    (item) => item.path === '/home/acme/brokers',
  );
}

it('links Brokers in the Work group for those who can work on deals', () => {
  expect(brokersLink(['deals.work'])).toMatchObject({
    group: 'work',
    label: 'common.brokers',
  });
  expect(messages.common).toHaveProperty('brokers', 'Brokers');
});

it('hides Brokers from someone without deals.work', () => {
  expect(brokersLink([])).toBeUndefined();
});
