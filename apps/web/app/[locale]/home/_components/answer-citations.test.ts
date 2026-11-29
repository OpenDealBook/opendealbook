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
  if (node.data?.hName === 'citation') {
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

  it('leaves a label with no matching citation as written', () => {
    expect(cited('Odd [other.pdf v1, p. 2].', [PAGES])).toBe(
      'Odd [other.pdf v1, p. 2].',
    );
  });

  it('leaves an escaped label as written while citing the same label unescaped', () => {
    expect(
      cited('a \\[cim.pdf v2, p. 4-5\\] b [cim.pdf v2, p. 4-5]', [PAGES]),
    ).toBe('a [cim.pdf v2, p. 4-5] b |{0}');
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
      cited('See [[cim.pdf v2, p. 4-5]][ref].\n\n[ref]: https://example.com', [
        PAGES,
      ]),
    ).toBe('See |[cim.pdf v2, p. 4-5]|.|');
  });

  it('leaves a label as written when its brackets cannot be found in the source', () => {
    expect(cited('See &#91;cim.pdf v2, p. 4-5].', [PAGES])).toBe(
      'See [cim.pdf v2, p. 4-5].',
    );
  });

  it('cites a label whose document name reads as a web address', () => {
    expect(
      cited('x [www.acme.com.pdf v2, p. 4-5] y, see www.acme.com today', [
        { ...PAGES, documentName: 'www.acme.com.pdf' },
      ]),
    ).toBe('x |{0}| y, see |{link www.acme.com}| today');
  });

  it('leaves the text of a link as written', () => {
    expect(
      cited('See [[cim.pdf v2, p. 4-5]](https://example.com).', [PAGES]),
    ).toBe('See |{link [cim.pdf v2, p. 4-5]}|.');
  });

  it('cites a label after a heading that ends an unclosed backtick', () => {
    expect(cited('# a `b\n[cim.pdf v2, p. 4-5]`', [PAGES])).toBe('a `b|{0}|`');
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

  it('keeps the prose of an html block as text while dropping its citation tag', () => {
    expect(
      cited('<div>Real prose <citation index="0"></citation></div>', [PAGES]),
    ).toBe('<div>Real prose </div>');
  });

  it('drops citation tags written as raw html', () => {
    expect(
      cited(
        'Trust me <citation index="0"></citation>.\n\n<citation index="0"></citation>\n\n# a `b\n<citation index="0"></citation>`',
        [PAGES],
      ),
    ).toBe('Trust me |.||a `b|`');
  });
});
