import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AnswerPart } from './parts';
import { parseStoredParts, partsText, withPartsText } from './stored-parts';

const warn = vi.hoisted(() => vi.fn());

vi.mock('@odb/shared/logger', () => ({ getLogger: () => ({ warn }) }));

const CIM_ID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const MODEL_ID = '3f2504e0-4f89-41d3-9a0c-0305e82c3302';

const shown = { kind: 'document', v: 1, version: 1 } as const;
const CIM: AnswerPart = {
  ...shown,
  id: 1,
  documentId: CIM_ID,
  documentName: 'cim.pdf',
  page: 3,
  note: 'The customer list.',
};
const MODEL: AnswerPart = {
  ...shown,
  id: 2,
  documentId: MODEL_ID,
  documentName: 'model.xlsx',
  sheet: 'P&L',
};
const LEASE: AnswerPart = {
  ...shown,
  id: 3,
  documentId: '3f2504e0-4f89-41d3-9a0c-0305e82c3303',
  documentName: 'lease.pdf',
};

describe('partsText', () => {
  it('writes each part as a searchable line naming where it opens and its note', () => {
    expect(partsText([CIM, MODEL, LEASE])).toBe(
      'Document: cim.pdf (page 3). The customer list.\nDocument: model.xlsx (sheet P&L)\nDocument: lease.pdf',
    );
  });
});

describe('withPartsText', () => {
  const readable = new Set([CIM_ID, MODEL_ID]);

  it('replaces each figure marker with the text of its part and removes a marker with no part', () => {
    expect(
      withPartsText(
        'Customers are here.\n[[figure 1]]\nAlso [[figure 9]].',
        [CIM],
        readable,
      ),
    ).toBe(
      'Customers are here.\nDocument: cim.pdf (page 3). The customer list.\nAlso .',
    );
  });

  it('writes the text of a part only at its first marker', () => {
    expect(
      withPartsText('[[figure 1]] and again [[figure 1]].', [CIM], readable),
    ).toBe('Document: cim.pdf (page 3). The customer list. and again .');
  });

  it('appends the text of each part the answer never placed', () => {
    expect(withPartsText('See [[figure 2]].', [CIM, MODEL], readable)).toBe(
      'See Document: model.xlsx (sheet P&L).\nDocument: cim.pdf (page 3). The customer list.',
    );
  });

  it('keeps the name but drops the note of a part whose document is no longer readable', () => {
    expect(withPartsText('[[figure 1]]', [CIM], new Set([MODEL_ID]))).toBe(
      'Document: cim.pdf (page 3)',
    );
  });
});

describe('parseStoredParts', () => {
  beforeEach(() => {
    warn.mockClear();
  });

  it('keeps the parts that parse and drops the rest', () => {
    expect(
      parseStoredParts(
        [CIM, { id: 'part-1', kind: 'chart', v: 1, title: 'Revenue chart' }],
        'question-1',
      ),
    ).toEqual([CIM]);
  });

  it.each(['doc-1', '', `${CIM_ID}\0`, `{${CIM_ID}}`])(
    'drops a part whose document id %j is not a plain hyphenated uuid',
    (documentId) => {
      expect(
        parseStoredParts([{ ...CIM, documentId }, MODEL], 'question-1'),
      ).toEqual([MODEL]);
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ questionId: 'question-1' }),
        'Dropped a stored AI answer part that does not parse',
      );
    },
  );

  it('keeps a part whose document id has no uuid version', () => {
    const part = { ...CIM, documentId: '00000000-0000-0000-0000-000000000001' };

    expect(parseStoredParts([part], 'question-1')).toEqual([part]);
  });

  it('reads an uppercase document id as the lowercase id the database returns', () => {
    expect(
      parseStoredParts(
        [{ ...CIM, documentId: CIM_ID.toUpperCase() }],
        'question-1',
      ),
    ).toEqual([CIM]);
  });
});
