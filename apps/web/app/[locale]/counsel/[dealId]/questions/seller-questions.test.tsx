// @vitest-environment jsdom
import { NextIntlClientProvider } from 'next-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import messages from '../../../../../messages/en.json';
import { SellerQuestions } from './seller-questions';

function parse(markup: string) {
  return new DOMParser().parseFromString(markup, 'text/html');
}

describe('SellerQuestions', () => {
  it('shows each question with its status and the thread under it', () => {
    const document = parse(
      renderToStaticMarkup(
        <SellerQuestions
          dealId={'deal1'}
          questions={[
            {
              id: 'q1',
              title: 'Customer list?',
              body: 'Top ten by revenue',
              status: 'answered',
              messages: [
                { side: 'internal', body: 'Revenue for 2025 please' },
                { side: 'seller', body: 'Attached the list' },
              ],
              files: [{ documentId: 'doc1', name: 'customers.xlsx' }],
            },
          ]}
        />,
      ),
    );

    expect(document.querySelector('h3')?.textContent).toBe('Customer list?');
    expect(document.body.textContent).toContain('Top ten by revenue');
    expect(document.body.textContent).toContain('Answered');
    expect(
      [...document.querySelectorAll('li')].map((item) => item.textContent),
    ).toEqual([
      'Deal team: Revenue for 2025 please',
      'Seller: Attached the list',
      'customers.xlsx',
    ]);
    expect(document.querySelector('li a')?.getAttribute('href')).toBe(
      '/counsel/deal1/data-room/files/doc1?disposition=download',
    );
  });

  it('offers no way to answer', () => {
    const document = parse(
      renderToStaticMarkup(
        <SellerQuestions
          dealId={'deal1'}
          questions={[
            {
              id: 'q1',
              title: 'Customer list?',
              body: null,
              status: 'open',
              messages: [],
              files: [],
            },
          ]}
        />,
      ),
    );

    expect(document.querySelector('textarea, button, form')).toBeNull();
  });

  it('says where questions will show when the seller has not been asked anything', () => {
    expect(
      renderToStaticMarkup(<SellerQuestions dealId={'deal1'} questions={[]} />),
    ).toContain('Questions the deal team asks the seller show here.');
  });

  it('shows the deal team check of an answer as results only', () => {
    const document = parse(
      renderToStaticMarkup(
        <NextIntlClientProvider locale={'en'} messages={messages}>
          <SellerQuestions
            dealId={'deal1'}
            questions={[
              {
                id: 'q1',
                title: 'Customer churn?',
                body: null,
                status: 'answered',
                messages: [{ side: 'seller', body: 'Churn is under 5%' }],
                files: [],
                check: {
                  status: 'checked',
                  overall: 'contradicted',
                  findings: [
                    {
                      claim: 'Churn is under 5%',
                      verdict: 'contradicted',
                      citations: [
                        {
                          documentId: 'doc1',
                          documentName: 'customers.xlsx',
                          version: 1,
                          fromOcr: true,
                          sheet: 'Churn',
                          cellRange: 'B2',
                        },
                      ],
                    },
                  ],
                  failure_reason: null,
                  stale: true,
                },
              },
            ]}
          />
        </NextIntlClientProvider>,
      ),
    );
    const panel = document.querySelector('[data-answer-check]')!;

    expect(panel.querySelector('[data-overall]')?.textContent).toBe(
      'Contradicted',
    );
    expect(panel.querySelector('[data-claim-text]')?.textContent).toBe(
      'Churn is under 5%',
    );
    expect(panel.querySelector('[data-verdict]')?.textContent).toBe(
      'Contradicted',
    );
    const cited = panel.querySelector('li[data-claim] a')!;
    expect(cited.textContent).toBe('customers.xlsx v1, Churn!B2, From scan');
    expect(cited.getAttribute('href')).toBe(
      '/counsel/deal1/data-room/files/doc1?disposition=download',
    );
    expect(panel.textContent).toContain(
      'The answer, its files or the data room changed after this check.',
    );
    expect(panel.textContent).not.toContain('Suggested follow-up');
    expect(document.querySelector('button, textarea, form')).toBeNull();
  });

  function withCheck(check: Record<string, unknown>) {
    return parse(
      renderToStaticMarkup(
        <NextIntlClientProvider locale={'en'} messages={messages}>
          <SellerQuestions
            dealId={'deal1'}
            questions={[
              {
                id: 'q1',
                title: 'Customer churn?',
                body: null,
                status: 'answered',
                messages: [{ side: 'seller', body: 'Churn is under 5%' }],
                files: [],
                check: {
                  overall: null,
                  findings: [],
                  failure_reason: null,
                  stale: false,
                  status: 'checked',
                  ...check,
                },
              },
            ]}
          />
        </NextIntlClientProvider>,
      ),
    );
  }

  it('says a check is in progress, without a spinner', () => {
    const panel = withCheck({ status: 'running' }).querySelector(
      '[data-answer-check]',
    )!;

    expect(panel.textContent).toBe('A check is in progress.');
    expect(panel.querySelector('svg')).toBeNull();
  });

  it.each([
    [{ status: 'failed', failure_reason: 'too_long' }],
    [{ status: 'failed', failure_reason: 'interrupted' }],
    [{ status: 'credits_ran_out' }],
  ])('says only that the check did not finish for %o', (check) => {
    expect(
      withCheck(check).querySelector('[data-answer-check]')!.textContent,
    ).toBe("This check didn't finish.");
  });

  it('names a cited document and sheet as they really are', () => {
    const document = withCheck({
      overall: 'contradicted',
      findings: [
        {
          claim: 'Churn is under 5%',
          verdict: 'contradicted',
          citations: [
            {
              documentId: 'doc1',
              documentName: 'Customers [final].xlsx',
              version: 1,
              fromOcr: false,
              sheet: 'Churn [a]',
              cellRange: 'B2',
            },
          ],
        },
      ],
    });

    expect(document.querySelector('[data-claim] a')?.textContent).toBe(
      'Customers [final].xlsx v1, Churn [a]!B2',
    );
  });
});
