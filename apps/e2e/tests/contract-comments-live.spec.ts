import type { Locator, Page } from '@playwright/test';

import {
  card,
  completeTeamOnboarding,
  expect,
  newCredentials,
  test,
} from './fixtures';
import type { Auth } from './fixtures/auth';
import type { Cleanup } from './fixtures/cleanup';
import type { Contracts } from './fixtures/counsel';
import { createDeal } from './fixtures/deal';

import { setTimeout as sleep } from 'node:timers/promises';

async function dealWithSharedLoi(
  page: Page,
  {
    auth,
    cleanup,
    contracts,
  }: { auth: Auth; cleanup: Cleanup; contracts: Contracts },
) {
  const stamp = Date.now();

  await auth.signUp(page);
  const teamSlug = await completeTeamOnboarding(page, `Live Team ${stamp}`);
  const { dealId, dealPath } = await createDeal(
    page,
    teamSlug,
    `Live Deal ${stamp}`,
  );
  cleanup.track({
    kind: 'storage',
    bucket: 'data-room',
    prefix: `deal/${dealId}`,
  });
  await contracts.seed({
    dealId,
    versions: [{ party: 'buyer', summary: `Draft ${stamp}`, shared: true }],
  });

  return { dealId, dealPath };
}

async function postComment(scope: Locator, body: string) {
  const newComment = scope.locator('[data-new-comment]').last();
  await newComment.getByLabel('Comment', { exact: true }).fill(body);
  await newComment.getByRole('button', { name: 'Post comment' }).click();
}

test('contract comments and resolve or reopen reach the other side without a reload', async ({
  page,
  browser,
  auth,
  cleanup,
  counsel,
  contracts,
}) => {
  test.setTimeout(120 * 1000);

  const stamp = Date.now();
  const counselPerson = {
    email: newCredentials().email,
    name: `Bea Counsel ${stamp}`,
  };

  const { dealId, dealPath } = await dealWithSharedLoi(page, {
    auth,
    cleanup,
    contracts,
  });

  await page.goto(`${dealPath}/parties`);
  await counsel.inviteBuyerCounsel(page, counselPerson);
  const counselContext = await browser.newContext();
  const counselPage = await counselContext.newPage();
  await counsel.signIn(counselPage, { email: counselPerson.email, dealId });

  await page.goto(`${dealPath}/documents`);
  await counselPage.goto(`/counsel/${dealId}/contracts`);

  const body = `Is the price firm ${stamp}`;
  const team = card(page, 'LOI');
  const theirs = card(counselPage, 'LOI');
  await postComment(team, body);

  await expect(theirs.getByText(body)).toBeVisible();
  await theirs.getByRole('button', { name: 'Resolve' }).click();
  await expect(team.getByText(/^Resolved: /)).toBeVisible();
  await team.getByText(/^Resolved: /).click();
  await team.getByRole('button', { name: 'Reopen' }).click();
  await expect(theirs.getByRole('button', { name: 'Resolve' })).toBeVisible();

  await counselContext.close();
});

test('comments show on a slow connection while people are still posting', async ({
  page,
  browser,
  auth,
  cleanup,
  counsel,
  contracts,
}) => {
  test.setTimeout(90 * 1000);

  const stamp = Date.now();
  const { dealId, dealPath } = await dealWithSharedLoi(page, {
    auth,
    cleanup,
    contracts,
  });

  const emails = [newCredentials().email, newCredentials().email];
  await page.goto(`${dealPath}/parties`);
  for (const email of emails) {
    await counsel.inviteBuyerCounsel(page, { email });
    await expect(card(page, 'Counsel').getByRole('status')).toHaveText(
      `Invite sent to ${email}`,
    );
  }

  await page.goto(`${dealPath}/documents`);
  const posters = await Promise.all(
    emails.map(async (email) => {
      const poster = await (await browser.newContext()).newPage();
      await counsel.signIn(poster, { email, dealId });
      await poster.goto(`/counsel/${dealId}/contracts`);
      return poster;
    }),
  );

  // Each post lands before the previous refresh finishes, and the last refresh
  // ends after the 10 s wait: a page that catches up only once posting stops
  // shows too late.
  const refreshDelay = 3 * 1000;
  const postGap = 2 * 1000;
  const bodies = Array.from(
    { length: 5 },
    (_, turn) => `Point ${turn + 1} for review ${stamp}`,
  );
  const comment = (body: string) =>
    card(page, 'LOI').locator('[data-comment]').filter({ hasText: body });

  const delayedResponses: string[] = [];
  await page.route(
    (url) =>
      url.pathname === `${dealPath}/documents` && url.searchParams.has('_rsc'),
    async (route) => {
      const response = await route.fetch();
      delayedResponses.push(await response.text());
      await sleep(refreshDelay);
      await route.fulfill({ response });
    },
  );

  await Promise.all([
    expect(comment(bodies[0]!)).toBeVisible(),
    ...bodies.map(async (body, turn) => {
      await sleep(turn * postGap);
      await postComment(card(posters[turn % posters.length]!, 'LOI'), body);
    }),
  ]);
  await Promise.all(
    bodies.map((body) =>
      expect(comment(body)).toBeVisible({ timeout: 30 * 1000 }),
    ),
  );
  await page.unrouteAll({ behavior: 'wait' });

  expect(
    delayedResponses.some((response) => response.includes(bodies[0]!)),
    'the route delayed the refresh that carried the first comment; without that this test proves nothing',
  ).toBe(true);

  await Promise.all(posters.map((poster) => poster.context().close()));
});
