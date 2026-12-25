import { describe, expect, it } from 'vitest';

import {
  BRACKETED_TEXT,
  citationLabel,
  citationTitle,
  oneLine,
  withoutDraftLabels,
} from './citations';

const document = {
  documentId: 'doc-1',
  documentName: 'cim.pdf',
  version: 2,
  fromOcr: false,
};

describe('citationLabel', () => {
  it('names a page range', () => {
    expect(citationLabel({ ...document, pageFrom: 4, pageTo: 5 })).toBe(
      'cim.pdf v2, p. 4-5',
    );
  });

  it('names a sheet and cell range', () => {
    expect(
      citationLabel({
        ...document,
        documentName: 'model.xlsx',
        version: 1,
        sheet: 'Sheet1',
        cellRange: 'A1:C9',
      }),
    ).toBe('model.xlsx v1, Sheet1!A1:C9');
  });
});

describe('a label for a name with brackets, line breaks or control characters', () => {
  it.each([
    ['Lease [final].pdf', 'Lease (final).pdf'],
    ['a\nb\rc.pdf', 'a b c.pdf'],
    ['a\u2028b\u2029c.pdf', 'a b c.pdf'],
    ['a\u0085b\tc.pdf', 'a b c.pdf'],
  ])('prints the document name %j as %j', (documentName, shown) => {
    expect(
      citationLabel({ ...document, documentName, pageFrom: 3, pageTo: 3 }),
    ).toBe(`${shown} v2, p. 3`);
  });

  it('prints a sheet name the same way, and is recognizable as one label', () => {
    const label = citationLabel({
      ...document,
      sheet: 'P&L [a]\nb',
      cellRange: 'B2',
    });

    expect(label).toBe('cim.pdf v2, P&L (a) b!B2');
    expect([...`Rent [${label}].`.matchAll(BRACKETED_TEXT)][0]![1]).toBe(label);
  });
});

describe('citationTitle', () => {
  it('names the document and sheet as they really are', () => {
    expect(
      citationTitle({
        ...document,
        documentName: 'Model [final].xlsx',
        sheet: 'P&L [a]',
        cellRange: 'B2',
      }),
    ).toBe('Model [final].xlsx v2, P&L [a]!B2');
  });
});

describe('oneLine', () => {
  it('turns line breaks and control characters into spaces and keeps brackets', () => {
    expect(oneLine('a\nb\r\u2028\u2029\u0085\t[final].pdf')).toBe(
      'a b     [final].pdf',
    );
  });
});

describe('withoutDraftLabels', () => {
  it('removes citation labels and bracketed names with a version', () => {
    expect(
      withoutDraftLabels(
        'A [cim.pdf v2, p. 4] B [cim.pdf v2, p. 4-5] C [model.xlsx v1, P&L!A1:C9] D [Lease (signed).pdf v2] E [Exhibit A] [TBD].',
      ),
    ).toBe('A B C D E [Exhibit A] [TBD].');
  });

  it('keeps bracketed text that only holds a version mid-way', () => {
    expect(withoutDraftLabels('Rent [see v2, then call].')).toBe(
      'Rent [see v2, then call].',
    );
  });
});
