import { initializeSentryClient } from '@odb/sentry/client';

initializeSentryClient();

window.addEventListener('popstate', (event) =>
  window.dispatchEvent(
    new CustomEvent('popstatebeforerouter', { detail: event }),
  ),
);
