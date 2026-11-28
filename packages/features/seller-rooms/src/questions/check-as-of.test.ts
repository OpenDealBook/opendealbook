import { describe, expect, it } from 'vitest';

import { checkAsOf } from './queries';

const STARTED = '2026-11-02T12:00:00.000Z';
const running = {
  status: 'running' as const,
  failure_reason: null,
  created_at: STARTED,
};

describe('checkAsOf', () => {
  it('shows a check still running after 10 minutes as interrupted', () => {
    expect(
      checkAsOf(running, Date.parse(STARTED) + 10 * 60_000 + 1),
    ).toMatchObject({ status: 'failed', failure_reason: 'interrupted' });
  });

  it('leaves a check running for under 10 minutes alone', () => {
    expect(checkAsOf(running, Date.parse(STARTED) + 9 * 60_000)).toEqual(
      running,
    );
  });

  it('leaves a finished check alone', () => {
    const checked = { ...running, status: 'checked' as const };

    expect(checkAsOf(checked, Date.parse(STARTED) + 60 * 60_000)).toEqual(
      checked,
    );
  });
});
