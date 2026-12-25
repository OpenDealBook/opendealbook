import { createClient } from '@supabase/supabase-js';

import { describe, expect, it } from 'vitest';

import type { Database } from '@odb/supabase';

import { runRoomTool, type RoomToolContext } from './room-tools';
import {
  answerTools,
  documentTools,
  runDocumentTool,
  scopedToolSet,
  type DocumentReads,
  type DocumentToolContext,
} from './tools';

const unreachedContext = {} as DocumentToolContext;

function toolResultFor(name: string, input: unknown) {
  return runDocumentTool(unreachedContext, { id: 'call-0', name, input });
}

describe('document tool arguments', () => {
  it.each([
    [
      'read_document_pages',
      {
        type: 'object',
        properties: {
          document_id: {
            type: 'string',
            description:
              'The document id from search_documents or list_documents.',
          },
          from_page: { type: 'integer', description: 'First page to read.' },
          to_page: { type: 'integer', description: 'Last page to read.' },
        },
        required: ['document_id', 'from_page', 'to_page'],
        additionalProperties: false,
      },
    ],
    [
      'list_documents',
      {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            description:
              'List only documents whose name contains this text, ignoring case. Every character is literal. At most 200 characters.',
          },
        },
        required: [],
        additionalProperties: false,
      },
    ],
    [
      'search_documents',
      {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'Words or phrases to search for.',
          },
          include_earlier_versions: {
            type: 'boolean',
            description: 'Also search earlier versions of each document.',
          },
        },
        required: ['query'],
        additionalProperties: false,
      },
    ],
  ])('sends the %s schema to the provider', (name, inputSchema) => {
    expect(
      documentTools.find((tool) => tool.name === name)?.inputSchema,
    ).toEqual(inputSchema);
  });

  it.each([
    ['list_documents', [], 'Arguments must be a JSON object.'],
    ['list_documents', null, 'Arguments must be a JSON object.'],
    ['list_documents', { deal: 'x' }, 'Unknown argument "deal".'],
    ['list_documents', { constructor: 1 }, 'Unknown argument "constructor".'],
    ['list_documents', { name: 7 }, 'Argument "name" must be a string.'],
    [
      'list_documents',
      { name: '' },
      'Argument "name" must be a name that is not blank.',
    ],
    [
      'list_documents',
      { name: '  ' },
      'Argument "name" must be a name that is not blank.',
    ],
    [
      'list_documents',
      { name: 'cim\0.pdf' },
      'Argument "name" must be a name without NUL characters.',
    ],
    [
      'list_documents',
      { name: 'n'.repeat(201) },
      'Argument "name" must be at most 200 characters.',
    ],
    [
      'search_past_answers',
      { query: 'q', toString: 'x' },
      'Unknown argument "toString".',
    ],
    ['search_documents', { extra: 1, query: 7 }, 'Unknown argument "extra".'],
    ['search_past_answers', {}, 'Missing argument "query".'],
    ['search_documents', { query: 7 }, 'Argument "query" must be a string.'],
    [
      'search_documents',
      { query: 'revenue', include_earlier_versions: 'yes' },
      'Argument "include_earlier_versions" must be true or false.',
    ],
    [
      'list_sheets',
      { document_id: 'nope' },
      'Argument "document_id" must be a document id.',
    ],
    [
      'read_document_pages',
      {
        document_id: '00000000-0000-0000-0000-000000000001',
        from_page: 1.5,
        to_page: 2,
      },
      'Argument "from_page" must be a page number.',
    ],
    [
      'read_document_pages',
      {
        document_id: '00000000-0000-0000-0000-000000000001',
        from_page: 1,
        to_page: 2 ** 60,
      },
      'Argument "to_page" must be a page number.',
    ],
    [
      'read_document_pages',
      {
        document_id: '00000000-0000-0000-0000-000000000001',
        from_page: 2 ** 60,
        to_page: 2,
      },
      'Argument "from_page" must be a page number.',
    ],
    [
      'read_sheet_range',
      { document_id: '00000000-0000-0000-0000-000000000001', sheet: 'P&L' },
      'Missing argument "a1_range".',
    ],
    [
      'search_documents',
      { query: 'lease\0' },
      'Argument "query" must be text without NUL characters.',
    ],
    [
      'search_past_answers',
      { query: 'lease\0' },
      'Argument "query" must be text without NUL characters.',
    ],
    [
      'read_sheet_range',
      {
        document_id: '00000000-0000-0000-0000-000000000001',
        sheet: 'P&L\0',
        a1_range: 'A1:C9',
      },
      'Argument "sheet" must be text without NUL characters.',
    ],
    [
      'read_sheet_range',
      {
        document_id: '00000000-0000-0000-0000-000000000001',
        sheet: 'P&L',
        a1_range: 'A1\0',
      },
      'Argument "a1_range" must be text without NUL characters.',
    ],
  ])('%s rejects %j', async (name, input, message) => {
    expect(await toolResultFor(name, input)).toEqual({
      content: message,
      isError: true,
      citations: [],
    });
  });

  it('search_faq rejects a query that holds a NUL character', async () => {
    expect(
      await runRoomTool({} as RoomToolContext, {
        id: 'call-0',
        name: 'search_faq',
        input: { query: 'lease\0' },
      }),
    ).toEqual({
      content: 'Argument "query" must be text without NUL characters.',
      isError: true,
      citations: [],
    });
  });
});

describe('show_document arguments', () => {
  const DOCUMENT_ID = '00000000-0000-0000-0000-000000000001';

  it('sends the provider its arguments without length limits', () => {
    expect(
      answerTools.definitions.find(({ name }) => name === 'show_document')
        ?.inputSchema,
    ).toEqual({
      type: 'object',
      properties: {
        document_id: {
          type: 'string',
          description:
            'The document id from search_documents or list_documents.',
        },
        page: {
          type: 'integer',
          description: 'Page to open the document at; leave out with sheet.',
        },
        sheet: {
          type: 'string',
          description: 'Sheet to open a workbook at; leave out with page.',
        },
        note: {
          type: 'string',
          description:
            'One short sentence on what the reader finds there, at most 200 characters.',
        },
      },
      required: ['document_id'],
      additionalProperties: false,
    });
  });

  it.each([
    [{}, 'Missing argument "document_id".'],
    [
      { document_id: DOCUMENT_ID, note: 'n'.repeat(201) },
      'Argument "note" must be at most 200 characters.',
    ],
    [
      { document_id: DOCUMENT_ID, page: 1.5 },
      'Argument "page" must be a page number.',
    ],
    [
      { document_id: DOCUMENT_ID, page: 0 },
      'Argument "page" must be a page number of 1 or more.',
    ],
    [
      { document_id: DOCUMENT_ID, sheet: 's'.repeat(121) },
      'Argument "sheet" must be at most 120 characters.',
    ],
    [
      { document_id: DOCUMENT_ID, page: 2, sheet: 'P&L' },
      'Argument "sheet" must be left out when page is given.',
    ],
  ])('rejects %j before reading anything', async (input, message) => {
    expect(
      await answerTools.run(unreachedContext, {
        id: 'call-0',
        name: 'show_document',
        input,
      }),
    ).toEqual({ content: message, isError: true, citations: [] });
  });
});

describe('list_documents', () => {
  const row = {
    document_id: '00000000-0000-0000-0000-000000000001',
    name: 'cim.pdf',
    version: 1,
    page_count: 4,
    sheets: ['P&L'],
  };

  function listing(total: number, rows = [row]) {
    const asked: unknown[] = [];
    const reads = {
      listDocuments: async (_context, args) => {
        asked.push(args);
        return { data: rows, count: total };
      },
    } as Partial<DocumentReads<null>> as DocumentReads<null>;
    const { run } = scopedToolSet(reads);
    return {
      asked,
      list: (input: unknown) =>
        run(null, { id: 'call-0', name: 'list_documents', input }),
    };
  }

  it('asks for the first 200 documents whose name matches the filter', async () => {
    const { asked, list } = listing(1);

    await list({ name: 'cim' });

    expect(asked).toEqual([{ name: 'cim', limit: 200 }]);
  });

  it('trims the filter before measuring it', async () => {
    const { asked, list } = listing(1);

    await list({ name: ` ${'n'.repeat(200)} ` });

    expect(asked).toEqual([{ name: 'n'.repeat(200), limit: 200 }]);
  });

  it('says which name no document contains', async () => {
    const { list } = listing(0, []);

    expect((await list({ name: ' lease ' })).content).toBe(
      'No documents have a name containing "lease".',
    );
  });

  it('says there are no documents when an unfiltered list is empty', async () => {
    const { list } = listing(0, []);

    expect((await list({})).content).toBe('No documents.');
  });

  it('says how many documents match and how to find the rest when a filtered list is cut', async () => {
    const { list } = listing(2);

    expect((await list({ name: 'cim' })).content.split('\n').at(-1)).toBe(
      'Showing the first 1 of 2 matching documents by name. Use a longer name or search_documents to find the others.',
    );
  });

  it('asks for the first 200 documents of any name without a filter', async () => {
    const { asked, list } = listing(1);

    await list({});

    expect(asked).toEqual([{ limit: 200 }]);
  });

  it('says how many documents there are and how to find the rest when the list is cut', async () => {
    const { list } = listing(2);

    expect((await list({})).content.split('\n')).toEqual([
      'cim.pdf v1, document 00000000-0000-0000-0000-000000000001, sheets: P&L',
      'Showing the first 1 of 2 documents by name. Filter by name or use search_documents to find the others.',
    ]);
  });

  it('gives no hint when the list is whole', async () => {
    const { list } = listing(1);

    expect((await list({})).content).toBe(
      'cim.pdf v1, document 00000000-0000-0000-0000-000000000001, sheets: P&L',
    );
  });

  it.each([
    ['deal', runDocumentTool],
    ['room', runRoomTool],
  ])('requests %s documents in name then id order', async (_scope, run) => {
    const orders: (string | null)[] = [];
    const client = createClient<Database>('http://localhost', 'key', {
      auth: { persistSession: false },
      global: {
        fetch: async (url) => {
          orders.push(new URL(String(url)).searchParams.get('order'));
          return Response.json([], { headers: { 'content-range': '*/0' } });
        },
      },
    });

    await run(
      { client, dealId: 'deal', roomId: 'room' },
      { id: 'call-0', name: 'list_documents', input: {} },
    );

    expect(orders).toEqual(['name.asc,document_id.asc']);
  });
});

describe('names with line breaks and brackets', () => {
  const DOCUMENT_ID = '00000000-0000-0000-0000-000000000001';

  function workbook(name: string, sheets: string[], cells = true) {
    const read: string[] = [];
    const reads = {
      citedDocument: async () => ({
        documentId: DOCUMENT_ID,
        documentName: name,
        version: 1,
      }),
      readPages: async () => [],
      listSheets: async () =>
        sheets.map((sheet) => ({ sheet, used_range: 'A1:B2' })),
      readSheetRange: async (_context, args) => {
        read.push(args.sheet);
        return cells
          ? [
              {
                cell_range: 'B2',
                formulas: '',
                from_ocr: false,
                segment_id: 'segment-1',
                text: 'B2: 4%',
                truncated: false,
              },
            ]
          : [];
      },
      listDocuments: async () => ({
        data: [
          {
            document_id: DOCUMENT_ID,
            name,
            version: 1,
            page_count: 0,
            sheets,
          },
        ],
        count: 1,
      }),
    } as Partial<DocumentReads<null>> as DocumentReads<null>;
    const { run } = scopedToolSet(reads);
    return {
      read,
      run,
      call: (tool: string, input: object) =>
        run(null, {
          id: 'call-0',
          name: tool,
          input: { document_id: DOCUMENT_ID, ...input },
        }),
    };
  }

  function card(name: string, sheets: string[], input: object) {
    const client = createClient<Database>('http://localhost', 'key', {
      auth: { persistSession: false },
      global: {
        fetch: async (url) =>
          Response.json(
            new URL(String(url)).pathname.endsWith('/rpc/list_sheets')
              ? sheets.map((sheet) => ({ sheet, used_range: 'A1:B2' }))
              : [{ id: DOCUMENT_ID, name, version: 1 }],
          ),
      },
    });
    return answerTools.run(
      { client, dealId: 'deal' },
      {
        id: 'call-0',
        name: 'show_document',
        input: { document_id: DOCUMENT_ID, ...input },
      },
    );
  }

  it('lists a document and its sheets on one line', async () => {
    const { run } = workbook('Rent\nroll.xlsx', ['Units\r\n2026', 'Notes']);

    expect(
      (await run(null, { id: 'call-0', name: 'list_documents', input: {} }))
        .content,
    ).toBe(
      `Rent roll.xlsx v1, document ${DOCUMENT_ID}, sheets: Units  2026, Notes`,
    );
  });

  it('lists sheets on one line', async () => {
    const { call } = workbook('Rent roll.xlsx', ['Units\u20282026']);

    expect((await call('list_sheets', {})).content).toBe('Units 2026: A1:B2');
  });

  it.each([
    [
      'read_document_pages',
      { from_page: 1, to_page: 2 },
      [],
      'Rent roll.xlsx has no text on pages 1-2.',
    ],
    ['list_sheets', {}, [], 'Rent roll.xlsx has no sheets.'],
    [
      'read_sheet_range',
      { sheet: 'Q9', a1_range: 'A1' },
      ['Units'],
      'Rent roll.xlsx has no sheet "Q9".',
    ],
  ])(
    'names the document on one line when %s fails',
    async (tool, input, sheets, message) => {
      const { call } = workbook('Rent\nroll.xlsx', sheets);

      expect((await call(tool, input)).content).toBe(message);
    },
  );

  it('names the sheet on one line when a range holds no cells', async () => {
    const { call } = workbook('Rent roll.xlsx', ['Units\n2026'], false);

    expect(
      (await call('read_sheet_range', { sheet: 'Units 2026', a1_range: 'A1' }))
        .content,
    ).toBe('Units 2026!A1 holds no cells.');
  });

  it('reads and cites the real sheet named by its label', async () => {
    const { read, call } = workbook('Rent roll.xlsx', ['Units [a]']);

    const result = await call('read_sheet_range', {
      sheet: 'Units (a)',
      a1_range: 'B2',
    });

    expect(read).toEqual(['Units [a]']);
    expect(result.citations).toMatchObject([{ sheet: 'Units [a]' }]);
  });

  it('reads the sheet named exactly over one whose label is the same', async () => {
    const { read, call } = workbook('Rent roll.xlsx', [
      'Units [a]',
      'Units (a)',
    ]);

    await call('read_sheet_range', { sheet: 'Units (a)', a1_range: 'B2' });

    expect(read).toEqual(['Units (a)']);
  });

  it('says which name two sheets share when both have the label', async () => {
    const { read, call } = workbook('Rent roll.xlsx', [
      'Units [a]',
      'Units (a]',
    ]);

    const result = await call('read_sheet_range', {
      sheet: 'Units (a)',
      a1_range: 'B2',
    });

    expect(read).toEqual([]);
    expect(result).toMatchObject({
      content: 'In Rent roll.xlsx, "Units (a)" matches more than one sheet.',
      isError: true,
    });
  });

  it('reads a sheet by the name list_sheets prints for it', async () => {
    const { read, call } = workbook('Rent roll.xlsx', ['Units [a]\nb']);

    await call('read_sheet_range', { sheet: 'Units [a] b', a1_range: 'B2' });

    expect(read).toEqual(['Units [a]\nb']);
  });

  it('reads the sheet printed as the name before one whose label matches it', async () => {
    const { read, call } = workbook('Rent roll.xlsx', ['X\ty[1]', 'X\ty(1)']);

    await call('read_sheet_range', { sheet: 'X y(1)', a1_range: 'B2' });

    expect(read).toEqual(['X\ty(1)']);
  });

  it('names a missing sheet on one line', async () => {
    const { call } = workbook('Rent roll.xlsx', ['Units']);

    expect(
      (await call('read_sheet_range', { sheet: 'Q\n9', a1_range: 'B2' }))
        .content,
    ).toBe('Rent roll.xlsx has no sheet "Q 9".');
  });

  it('opens a card at the real sheet named by its label', async () => {
    expect(
      (await card('Rent roll.xlsx', ['Units [a]'], { sheet: 'Units (a)' }))
        .part,
    ).toMatchObject({ sheet: 'Units [a]' });
  });

  it('makes no card for a sheet the workbook lacks', async () => {
    expect(await card('Rent\nroll.xlsx', ['Units'], { sheet: 'Q9' })).toEqual({
      content: 'Rent roll.xlsx has no sheet "Q9".',
      isError: true,
      citations: [],
    });
  });

  it('names the document of a card on one line', async () => {
    expect((await card('Rent\nroll.xlsx', [], { page: 1 })).content).toBe(
      'Card ready for Rent roll.xlsx v1.',
    );
  });
});
