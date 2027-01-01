import { completeTeamOnboarding, db, expect, test } from './fixtures';
import { WEB_URL } from './fixtures/stack';

test("a notice reaches the open bell through the app's own realtime address without a reload", async ({
  page,
  auth,
}) => {
  test.setTimeout(120 * 1000);

  const stamp = Date.now();
  await auth.signUp(page);
  const teamSlug = await completeTeamOnboarding(page, `Bell Team ${stamp}`);
  const [team] = await db.rows<{ id: string }>(
    'accounts',
    `slug=eq.${teamSlug}&select=id`,
  );

  const realtimeUrl = `${WEB_URL.replace('http', 'ws')}/supabase/realtime/v1/websocket?`;
  const received: string[] = [];
  const teamHome = await page.context().newPage();
  teamHome.on('websocket', (socket) => {
    if (socket.url().startsWith(realtimeUrl)) {
      socket.on('framereceived', ({ payload }) =>
        received.push(payload.toString()),
      );
    }
  });
  const firstList = teamHome.waitForResponse((response) =>
    response.url().startsWith(`${WEB_URL}/supabase/rest/v1/notifications?`),
  );

  await teamHome.goto(`/home/${teamSlug}`);
  await firstList;
  await expect
    .poll(() => received.join('\n'), {
      message: `a live subscription over ${realtimeUrl}`,
      timeout: 30 * 1000,
    })
    .toContain('Subscribed to PostgreSQL');

  await teamHome.getByRole('button', { name: /^Notifications/ }).click();
  const body = `Lease assignment is in ${stamp}`;
  await db.insert('notifications', { account_id: team!.id, body });

  await expect(teamHome.getByText(body)).toBeVisible();
});
