import type {
  Link,
  Nodes,
  Parent,
  PhrasingContent,
  Root,
  RootContent,
  Text,
} from 'mdast';
import type { Transformer } from 'unified';

import { citationLabel, type DocumentCitation } from '@odb/ai/citations';

const LABEL = /\[([^[\]]+ v\d+, [^[\]]+)\](?!\()/g;
const MODEL_WRITTEN_TAG = /<\/?(?:citation|figure)(?=[\s/>])[^>]*>/gi;

function citationNode(index: number): PhrasingContent {
  return {
    type: 'emphasis',
    data: { hName: 'citation', hProperties: { index: String(index) } },
    children: [],
  };
}

function linkText(link: Link): string {
  return link.children
    .map((child) => (child.type === 'text' ? child.value : ''))
    .join('');
}

function bracketEscapes(source: string, bracket: RegExp): boolean[] {
  return [...source.matchAll(bracket)].map(
    ([backslashesAndBracket]) => backslashesAndBracket.length % 2 === 0,
  );
}

function occurrences(text: string, bracket: string): number {
  return text.split(bracket).length - 1;
}

function offset(node: Parent | Nodes, edge: 'start' | 'end'): number {
  const value = node.position?.[edge].offset;
  if (value === undefined) {
    throw new Error(`No source position on a ${node.type} node`);
  }
  return value;
}

function isLiteralAutolink(link: Link): boolean {
  const text = linkText(link);
  return [text, `http://${text}`, `mailto:${text}`].includes(link.url);
}

export function remarkCitations({
  citations,
}: {
  citations: DocumentCitation[];
}) {
  function citeRun(run: (Text | Link)[], source: string): PhrasingContent[] {
    const segments = run.map((node) => ({
      node,
      value: node.type === 'text' ? node.value : linkText(node),
    }));
    const joined = segments.map(({ value }) => value).join('');
    // The run text and its source slice hold the same brackets in the same order.
    const opens = bracketEscapes(source, /\\*\[/g);
    const closes = bracketEscapes(source, /\\*\]/g);
    const labels = [...joined.matchAll(LABEL)].flatMap((match) => {
      const index = citations.findIndex(
        (citation) => citationLabel(citation) === match[1],
      );
      const to = match.index + match[0].length;
      const literal =
        opens[occurrences(joined.slice(0, match.index), '[')] !== false ||
        closes[occurrences(joined.slice(0, to - 1), ']')] !== false;
      return index === -1 || literal ? [] : [{ from: match.index, to, index }];
    });

    let end = 0;
    return segments.flatMap(({ node, value }) => {
      const start = end;
      end += value.length;
      const inside = labels.filter(
        (label) => label.from < end && label.to > start,
      );
      if (node.type === 'link' && inside.length === 0) {
        return [node];
      }
      const pieces: PhrasingContent[] = [];
      let at = start;
      for (const label of inside) {
        if (label.from >= start) {
          pieces.push(
            { type: 'text', value: joined.slice(at, label.from) },
            citationNode(label.index),
          );
        }
        at = Math.min(label.to, end);
      }
      pieces.push({ type: 'text', value: joined.slice(at, end) });
      return pieces.filter(
        (piece) => piece.type !== 'text' || piece.value !== '',
      );
    });
  }

  function cite(parent: Parent, inLink: boolean, markdown: string) {
    const children: RootContent[] = [];
    let run: (Text | Link)[] = [];
    let runStart = offset(parent, 'start');
    const flush = (runEnd: number) => {
      children.push(
        ...(inLink ? run : citeRun(run, markdown.slice(runStart, runEnd))),
      );
      run = [];
    };
    for (const child of parent.children) {
      if (
        child.type === 'text' ||
        (child.type === 'link' && isLiteralAutolink(child))
      ) {
        run.push(child);
        continue;
      }
      flush(offset(child, 'start'));
      runStart = offset(child, 'end');
      if (child.type === 'html') {
        const value = child.value.replace(MODEL_WRITTEN_TAG, '');
        if (value !== '') {
          children.push({ type: 'text', value });
        }
        continue;
      }
      if ('children' in child) {
        cite(
          child,
          inLink || child.type === 'link' || child.type === 'linkReference',
          markdown,
        );
      }
      children.push(child);
    }
    flush(offset(parent, 'end'));
    parent.children = children;
  }

  const transformer: Transformer<Root> = (tree, file) =>
    cite(tree, false, String(file));
  return transformer;
}
