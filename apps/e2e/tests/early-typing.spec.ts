import { completeTeamOnboarding, expect, test } from './fixtures';
import { createDeal } from './fixtures/deal';

test('a deadline typed before the page is interactive is saved', async ({
  page,
  auth,
}) => {
  test.setTimeout(120 * 1000);

  const stamp = Date.now();
  await auth.signUp(page);
  const teamSlug = await completeTeamOnboarding(page, `Early Team ${stamp}`);
  const { dealPath } = await createDeal(page, teamSlug, `Early Deal ${stamp}`);
  const date = page.getByLabel('Must close by');
  const reason = page.getByLabel('Why that date');

  const typed = Promise.withResolvers<void>();
  await page.route(/\/_next\/static\/chunks\/.+\.js/, async (route) => {
    await typed.promise;
    await route.continue();
  });
  await page.goto(`${dealPath}/lenders`, { waitUntil: 'commit' });
  await date.fill('2027-03-15');
  await reason.fill('Seller retires in March');
  typed.resolve();

  // Save clicked before hydration submits the form natively; React sets this key
  // when it hydrates the field.
  await reason.evaluate(async (input) => {
    while (!Object.keys(input).some((key) => key.startsWith('__reactProps$'))) {
      await new Promise(requestAnimationFrame);
    }
  });
  await Promise.all([
    page.waitForResponse((response) =>
      (response.request().postData() ?? '').includes('must_close_by'),
    ),
    page.getByRole('button', { name: 'Save deadline' }).click(),
  ]);

  await page.goto(`${dealPath}/lenders`);
  await expect(date).toHaveValue('2027-03-15');
  await expect(reason).toHaveValue('Seller retires in March');
});
