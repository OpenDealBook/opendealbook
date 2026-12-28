// @vitest-environment jsdom
import { act } from 'react';

import { createRoot, hydrateRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const router = vi.hoisted(() => ({ replace: vi.fn() }));

vi.mock('next/navigation', () => ({
  useRouter: () => router,
  usePathname: () => '/home/t/deals',
  useSearchParams: () => new URLSearchParams(),
}));

import { DealsFilters } from './deals-filters';

let container: HTMLDivElement;
let root: Root;

function filters(q?: string) {
  return (
    <DealsFilters
      filters={{ q }}
      sort={'updated'}
      stageOptions={[]}
      resolutionOptions={[]}
      listingStatusOptions={[]}
      industryOptions={[]}
      locationOptions={[]}
      starredCount={0}
      archivedCount={0}
      examplesCount={4}
    />
  );
}

async function render(q?: string) {
  await act(async () => {
    root.render(filters(q));
  });
}

function searchBox() {
  return container.querySelector<HTMLInputElement>(
    'input[placeholder="Search deals"]',
  )!;
}

beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  vi.useRealTimers();
  act(() => root.unmount());
  container.remove();
});

describe('DealsFilters', () => {
  it.each([
    ['no search', undefined],
    ['another search', 'plumbing'],
  ])(
    'searches for text typed before the page was interactive, over %s in the URL',
    async (_, q) => {
      vi.useFakeTimers();
      act(() => root.unmount());
      container.innerHTML = renderToString(filters(q));
      searchBox().value = 'bakery';

      await act(async () => {
        root = hydrateRoot(container, filters(q));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });

      expect(searchBox().value).toBe('bakery');
      expect(router.replace).toHaveBeenCalledWith('/home/t/deals?q=bakery', {
        scroll: false,
      });
    },
  );

  it('shows the search from the URL when it changes', async () => {
    await render('bakery');
    await render('plumbing');

    expect(searchBox().value).toBe('plumbing');

    await render();

    expect(searchBox().value).toBe('');
  });

  it('switches the list to example deals from the Examples filter', async () => {
    await render();

    const examples = [...container.querySelectorAll('label')].find((label) =>
      label.textContent?.startsWith('Examples (4)'),
    );
    await act(async () => {
      examples!.querySelector('button')!.click();
    });

    expect(router.replace).toHaveBeenCalledWith('/home/t/deals?examples=1', {
      scroll: false,
    });
  });

  it('offers a Filters button that opens the filter panel in a sheet', async () => {
    await render();

    const button = [...container.querySelectorAll('button')].find(
      (candidate) => candidate.textContent === 'Filters',
    );
    await act(async () => {
      button!.click();
    });

    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      'Examples (4)',
    );
  });
});
