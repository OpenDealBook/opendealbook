import { describe, expect, expectTypeOf, it } from 'vitest';

import type { TeamAi, ToolCall } from '@odb/workflows/team-ai';

import {
  type AnswerMode,
  answerWithDocuments,
  citationLabelsIn,
  type DealQuestion,
  dealQuestionMode,
  type FinishOutcome,
  type FinishTool,
  keptCitations,
  type QuestionOutcome,
} from './agent';
import { type DocumentToolContext, runDocumentTool } from './tools';

it('lets a mode read only through the client and deal of the question it answers', () => {
  expectTypeOf(dealQuestionMode).parameters.toEqualTypeOf<
    [{ dealName: string; locale: string }]
  >();
  expectTypeOf<Parameters<AnswerMode['runTool']>>().toEqualTypeOf<
    [DocumentToolContext, ToolCall]
  >();
});

it('gives a mode without a finish tool the answer outcomes and a mode with one the finish outcomes', () => {
  const question = {} as DealQuestion;
  const ai = {} as TeamAi;
  const finish: FinishTool<{ overall: string }> = {
    tool: { name: 'submit_check', description: '', inputSchema: {} },
    accept: () => ({ value: { overall: 'consistent' } }),
  };
  const answer = () =>
    answerWithDocuments(
      ai,
      question,
      dealQuestionMode({ dealName: 'Acme Plumbing', locale: 'en' }),
      () => {},
    );
  const check = () =>
    answerWithDocuments(
      ai,
      question,
      { system: '', tools: [], runTool: runDocumentTool, finish },
      () => {},
    );

  expectTypeOf(answer).returns.resolves.toEqualTypeOf<QuestionOutcome>();
  expectTypeOf<QuestionOutcome['status']>().toEqualTypeOf<
    'answered' | 'credits_ran_out' | 'failed'
  >();
  expectTypeOf(check).returns.resolves.toEqualTypeOf<
    FinishOutcome<{ overall: string }>
  >();
  expectTypeOf<FinishOutcome<unknown>['status']>().toEqualTypeOf<
    'finished' | 'ran_out' | 'no_submit' | 'credits_ran_out' | 'failed'
  >();
});

it('does not let a plain mode carry a finish tool', () => {
  const untyped: AnswerMode = {
    system: '',
    tools: [],
    runTool: runDocumentTool,
    // @ts-expect-error a finish tool needs a mode typed with its value
    finish: {
      tool: { name: 'submit_check', description: '', inputSchema: {} },
      accept: () => ({ error: 'Not checked.' }),
    },
  };

  expectTypeOf(untyped.finish).toEqualTypeOf<undefined>();
});

describe('citationLabelsIn', () => {
  it('finds each bracketed text shaped like a citation label, on one line', () => {
    expect(
      citationLabelsIn(
        'Revenue [cim.pdf v1, p. 2] [note] [x v1, y]\n[a v1,\n b] [model.xlsx v2, P&L!A1] [a] b]',
      ),
    ).toEqual(['cim.pdf v1, p. 2', 'x v1, y', 'model.xlsx v2, P&L!A1']);
  });
});

describe('keptCitations', () => {
  const read = [
    {
      documentId: 'd1',
      documentName: 'cim.pdf',
      version: 1,
      excerpt: 'Revenue was 1.4 million.',
      fromOcr: false,
      pageFrom: 1,
      pageTo: 3,
    },
  ];
  const cpuMilliseconds = (work: () => void) => {
    const before = process.threadCpuUsage();
    work();
    const { user, system } = process.threadCpuUsage(before);
    return (user + system) / 1_000;
  };
  const labels = 'a v1, '.repeat(34_000);

  it.each([
    ['an unclosed bracket', `Revenue [${labels}`, `Revenue [${labels}`],
    ['a closed bracket', `Revenue [${labels}x].`, 'Revenue.'],
    ['a sheet label', `Revenue [${labels}S!A1].`, 'Revenue.'],
    [
      'a label broken by a newline',
      `Revenue [${labels}\n!A1].`,
      `Revenue [${labels}\n!A1].`,
    ],
    [
      'a label broken by a carriage return',
      `Revenue [${labels}\r!A1].`,
      `Revenue [${labels}\r!A1].`,
    ],
  ])(
    'reads a 200 KB answer with %s in under a second of CPU time',
    (_, text, answer) => {
      expect(cpuMilliseconds(() => keptCitations(text, read))).toBeLessThan(
        1_000,
      );
      expect(keptCitations(text, read)).toEqual({ answer, citations: [] });
    },
  );

  it('keeps labels a tool read, drops other label-shaped brackets, and leaves other brackets alone', () => {
    expect(
      keptCitations(
        'Revenue [cim.pdf v1, p. 2] [cim.pdf v1, p. 9] [note] [x v1, y] [a] b]',
        read,
      ),
    ).toEqual({
      answer: 'Revenue [cim.pdf v1, p. 2] [note] [a] b]',
      citations: [{ ...read[0], pageFrom: 2, pageTo: 2 }],
    });
  });

  const bracketed = { ...read[0]!, documentName: 'Lease [final].pdf' };

  it('keeps a label whose document name was escaped, citing the real name', () => {
    const answer = 'Rent [Lease (final).pdf v1, p. 2].';

    expect(keptCitations(answer, [bracketed])).toEqual({
      answer,
      citations: [{ ...bracketed, pageFrom: 2, pageTo: 2 }],
    });
  });

  it('cites the first document read when two names are escaped to the same label', () => {
    const plain = {
      ...read[0]!,
      documentId: 'd2',
      documentName: 'Lease (final).pdf',
    };

    expect(
      keptCitations('[Lease (final).pdf v1, p. 2]', [bracketed, plain])
        .citations,
    ).toEqual([{ ...bracketed, pageFrom: 2, pageTo: 2 }]);
  });

  it('keeps a label whose sheet name was escaped, citing the real sheet', () => {
    const cells = {
      documentId: 'd3',
      documentName: 'model.xlsx',
      version: 1,
      fromOcr: false,
      sheet: 'P&L [a]',
      cellRange: 'A1:C9',
    };
    const answer = 'Rent [model.xlsx v1, P&L (a)!B2].';

    expect(keptCitations(answer, [cells])).toEqual({
      answer,
      citations: [{ ...cells, cellRange: 'B2' }],
    });
  });
});
