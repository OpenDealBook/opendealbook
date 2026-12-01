import type { Nodes } from 'mdast';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { describe, expect, it } from 'vitest';

import type { DocumentCitation } from '@odb/ai/citations';

import { remarkCitations } from './answer-citations';

const PAGES: DocumentCitation = {
  documentId: 'doc-cim',
  documentName: 'cim.pdf',
  version: 2,
  fromOcr: false,
  pageFrom: 4,
  pageTo: 5,
};

const CELLS: DocumentCitation = {
  documentId: 'doc-model',
  documentName: 'model.xlsx',
  version: 1,
  fromOcr: false,
  sheet: 'Sheet1',
  cellRange: 'A1:C9',
};

function flatten(node: Nodes): string {
  if (node.data?.hName === 'answer-citation') {
    return `{${String(node.data.hProperties?.index)}}`;
  }
  if (node.type === 'link') {
    return `{link ${node.children.map(flatten).join('|')}}`;
  }
  if (node.type === 'html') {
    return `{html ${node.value}}`;
  }
  if ('children' in node) {
    return node.children.map(flatten).join('|');
  }
  return 'value' in node ? node.value : '';
}

function cited(markdown: string, citations: DocumentCitation[]) {
  const processor = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkCitations, { citations });
  const tree = processor.parse(markdown);
  processor.runSync(tree, markdown);
  return flatten(tree);
}

describe('remarkCitations', () => {
  it('turns each known label in prose into a citation by its index', () => {
    expect(
      cited(
        'Grew [cim.pdf v2, p. 4-5] and **held [model.xlsx v1, Sheet1!A1:C9]**.',
        [PAGES, CELLS],
      ),
    ).toBe('Grew |{0}| and |held |{1}|.');
  });

  it('cites a label inside a heading', () => {
    expect(cited('# Grew [cim.pdf v2, p. 4-5]', [PAGES])).toBe('Grew |{0}');
  });

  it('leaves an escaped label as written while citing the same label unescaped', () => {
    expect(
      cited('a \\[cim.pdf v2, p. 4-5\\] b [cim.pdf v2, p. 4-5]', [PAGES]),
    ).toBe('a [cim.pdf v2, p. 4-5] b |{0}');
  });

  it('cites a label after an escaped backslash', () => {
    expect(cited('a \\\\[cim.pdf v2, p. 4-5]', [PAGES])).toBe('a \\|{0}');
  });

  it('leaves labels in inline code and code fences as written', () => {
    expect(
      cited('Code `[cim.pdf v2, p. 4-5]`\n\n```\n[cim.pdf v2, p. 4-5]\n```', [
        PAGES,
      ]),
    ).toBe('Code |[cim.pdf v2, p. 4-5]|[cim.pdf v2, p. 4-5]');
  });

  it('leaves the text of a reference link as written', () => {
    expect(
      cited(
        'See [**a** [cim.pdf v2, p. 4-5] **b**][ref].\n\n[ref]: https://example.com',
        [PAGES],
      ),
    ).toBe('See |a| [cim.pdf v2, p. 4-5] |b|.|');
  });

  it('cites a label whose document name reads as a web address', () => {
    expect(
      cited('x [www.example.com.pdf v2, p. 4-5] y, see www.example.com today', [
        { ...PAGES, documentName: 'www.example.com.pdf' },
      ]),
    ).toBe('x |{0}| y, see |{link www.example.com}| today');
  });

  it('leaves the text of a link as written', () => {
    expect(
      cited('See [**a** [cim.pdf v2, p. 4-5] **b**](https://example.com).', [
        PAGES,
      ]),
    ).toBe('See |{link a| [cim.pdf v2, p. 4-5] |b}|.');
  });

  it('drops citation and figure tags in any case, self-closing or split over lines, but not lookalike tags', () => {
    expect(
      cited(
        'a <CITATION index="0"></Citation> b <citation/> c <Figure\nindex="0"></FIGURE> d <citations></citations> e',
        [PAGES],
      ),
    ).toBe('a | b | c | d |<citations>|</citations>| e');
  });

  it('shows other raw html as written, in prose and in link text', () => {
    expect(
      cited('Say <b>bold</b> and [<i>x</i>](https://example.com).', []),
    ).toBe('Say |<b>|bold|</b>| and |{link <i>|x|</i>}|.');
  });

  it('drops citation tags written as raw html', () => {
    expect(
      cited(
        'Trust me <citation index="0"></citation>.\n\n<citation index="0"></citation>\n\n# a `b\n<citation index="0"></citation>`',
        [PAGES],
      ),
    ).toBe('Trust me |.||a `b|`');
  });

  it('keeps the escape of a label apart from the brackets of an explicit link', () => {
    expect(
      cited(
        '[a@example.com](mailto:a@example.com) \\[cim.pdf v2, p. 4-5\\] and [cim.pdf v2, p. 4-5]',
        [PAGES],
      ),
    ).toBe('{link a@example.com}| [cim.pdf v2, p. 4-5] and |{0}');
  });

  it('leaves labels as written in text whose brackets do not match its source', () => {
    expect(
      cited('&#91;&#93; \\[cim.pdf v2, p. 4-5\\] [cim.pdf v2, p. 4-5]', [
        PAGES,
      ]),
    ).toBe('[] [cim.pdf v2, p. 4-5] [cim.pdf v2, p. 4-5]');
  });

  it.each([
    ['[www.example.com](http://www.example.com)', 'www.example.com'],
    ['<https://example.com>', 'https://example.com'],
  ])('leaves a label around the link %s as written', (link, shown) => {
    expect(
      cited(`x [${link} v2, p. 4-5] y`, [{ ...PAGES, documentName: shown }]),
    ).toBe(`x [|{link ${shown}}| v2, p. 4-5] y`);
  });

  it('keeps a link whose text and address are a label', () => {
    expect(
      cited(
        '[cim.pdf v2, p. 4-5](<cim.pdf v2, p. 4-5>) [[cim.pdf v2, p. 4-5]](<[cim.pdf v2, p. 4-5]>)',
        [PAGES],
      ),
    ).toBe('{link cim.pdf v2, p. 4-5}| |{link [cim.pdf v2, p. 4-5]}');
  });

  it('cites each label at its place after a byte-order mark', () => {
    expect(
      cited(
        '\uFEFF[cim.pdf v2, p. 4-5] \\[cim.pdf v2, p. 4-5\\]\n\n**x**[cim.pdf v2, p. 4-5]',
        [PAGES],
      ),
    ).toBe('{0}| [cim.pdf v2, p. 4-5]|x|{0}');
  });

  it('drops an indented tag, at the top and inside a list item', () => {
    expect(
      cited(
        '  <figure index="0"></figure>\n\n- a\n\n    <figure index="0"></figure>',
        [PAGES],
      ),
    ).toBe('a');
  });

  it.each(['https://example.com/cim.pdf', 'deals@example.com'])(
    'cites a label whose document is named %s, in text and in a task',
    (name) => {
      expect(
        cited(`x [${name} v2, p. 4-5] y\n\n- [ ] [${name} v2, p. 4-5]`, [
          { ...PAGES, documentName: name },
        ]),
      ).toBe('x |{0}| y|{0}');
    },
  );

  it.each([
    ['www.example.com', '|www.example.com'],
    ['https://example.com', '|https://example.com'],
    ['mailto:a@example.com', 'mailto:|{link a@example.com}'],
    ['a@example.com', '|{link a@example.com}'],
  ])('cites a label touched by the address %s', (address, shown) => {
    expect(cited(`x ${address}[cim.pdf v2, p. 4-5] y`, [PAGES])).toBe(
      `x ${shown}|{0}| y`,
    );
  });

  it('cites a label touched by a web address that starts a task', () => {
    expect(cited('- [ ] www.example.com[cim.pdf v2, p. 4-5]', [PAGES])).toBe(
      'www.example.com|{0}',
    );
  });

  it('keeps a bracketed web address that is no label as a link beside one that is', () => {
    expect(
      cited('[www.example.com] x [www.example.com.pdf v2, p. 4-5]', [
        { ...PAGES, documentName: 'www.example.com.pdf' },
      ]),
    ).toBe('[|{link www.example.com}|]| x |{0}');
  });

  it('cites a label named like a web address before a link that reads as its own address', () => {
    expect(
      cited(
        'x [www.example.com.pdf v2, p. 4-5] [www.example.com](http://www.example.com) \\[y\\]',
        [{ ...PAGES, documentName: 'www.example.com.pdf' }],
      ),
    ).toBe('x |{0}| |{link www.example.com}| [y]');
  });

  it('leaves an escaped label named like a web address as written', () => {
    expect(
      cited('x \\[www.example.com.pdf v2, p. 4-5\\] y', [
        { ...PAGES, documentName: 'www.example.com.pdf' },
      ]),
    ).toBe('x [|{link www.example.com.pdf}| v2, p. 4-5] y');
  });

  it('drops a citation tag inside the text of a link that reads as its own address', () => {
    expect(cited('[x<citation index="0"></citation>](http://x)', [PAGES])).toBe(
      '{link x}',
    );
  });

  it.each([
    ['\\[cim.pdf v2, p. 4-5]', '[cim.pdf v2, p. 4-5]'],
    ['[cim.pdf v2, p. 4-5\\]', '[cim.pdf v2, p. 4-5]'],
  ])('leaves %s, escaped on one side, as written', (markdown, shown) => {
    expect(cited(markdown, [PAGES])).toBe(shown);
  });

  it('leaves a label formatted inside a link as written', () => {
    expect(
      cited('[**[cim.pdf v2, p. 4-5]**](https://example.com)', [PAGES]),
    ).toBe('{link [cim.pdf v2, p. 4-5]}');
  });

  it('cites a label before malformed parentheses', () => {
    expect(cited('[cim.pdf v2, p. 4-5](see the note)', [PAGES])).toBe(
      '{0}|(see the note)',
    );
  });

  it.each([
    [
      '<figure index="0"></figure> **b** [cim.pdf v2, p. 4-5]',
      ' **b** [cim.pdf v2, p. 4-5]',
    ],
    ['<citation index="0">\n    [ref]: x', '\n    [ref]: x'],
  ])('shows the text after a leading tag as written: %s', (markdown, shown) => {
    expect(cited(markdown, [PAGES])).toBe(shown);
  });

  it('shows the text after a tag inside an html block as written', () => {
    expect(cited('<div><figure></figure> **b**</div>', [PAGES])).toBe(
      '<div> **b**</div>',
    );
  });
});
