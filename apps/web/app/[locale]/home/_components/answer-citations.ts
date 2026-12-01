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

const LABEL = /\[([^[\]]+ v\d+, [^[\]]+)\]/g;
const MODEL_WRITTEN_TAG = /<\/?(?:citation|figure)(?=[\s/>])[^>]*>/gi;
const ESCAPE_OR_BRACKET = /\\[\\[\]]|[[\]]/g;

function citationNode(index: number): PhrasingContent {
  return {
    type: 'emphasis',
    data: { hName: 'answer-citation', hProperties: { index: String(index) } },
    children: [],
  };
}

function matchedUnescapedBrackets(text: string, source: string): Set<number> {
  const inText = [...text.matchAll(/[[\]]/g)];
  const inSource = [...source.matchAll(ESCAPE_OR_BRACKET)]
    .map(([token]) => token)
    .filter((token) => /[[\]]$/.test(token));
  const matches =
    inText.map(([bracket]) => bracket).join('') ===
    inSource.map((token) => token.at(-1)).join('');
  if (!matches) {
    return new Set();
  }
  return new Set(
    inText
      .filter((_, position) => inSource[position]!.length === 1)
      .map(({ index }) => index),
  );
}

function offset(node: Parent | Nodes, edge: 'start' | 'end'): number {
  const value = node.position?.[edge].offset;
  if (value === undefined) {
    throw new Error(`No source position on a ${node.type} node`);
  }
  return value;
}

function textOf(node: Text | Link): string {
  return node.type === 'text'
    ? node.value
    : node.children
        .map((child) => (child.type === 'text' ? child.value : ''))
        .join('');
}

// A GFM autolink has no position if a transform made it; otherwise its source is its text.
function isLiteralAutolink(link: Link, markdown: string): boolean {
  return (
    !link.position ||
    markdown.slice(offset(link, 'start'), offset(link, 'end')) === textOf(link)
  );
}

export function remarkCitations({
  citations,
}: {
  citations: DocumentCitation[];
}): Transformer<Root> {
  function citeRun(run: (Text | Link)[], source: string): PhrasingContent[] {
    const joined = run.map(textOf).join('');
    const matchedUnescaped = matchedUnescapedBrackets(joined, source);
    const labels = [...joined.matchAll(LABEL)].flatMap((match) => {
      const index = citations.findIndex(
        (citation) => citationLabel(citation) === match[1],
      );
      const to = match.index + match[0].length;
      const escapedOrMismatched =
        !matchedUnescaped.has(match.index) || !matchedUnescaped.has(to - 1);
      return index === -1 || escapedOrMismatched
        ? []
        : [{ from: match.index, to, index }];
    });

    let end = 0;
    return run.flatMap((node) => {
      const start = end;
      end += textOf(node).length;
      const overlapping = labels.filter(
        (label) => label.from < end && label.to > start,
      );
      if (node.type === 'link' && overlapping.length === 0) {
        return [node];
      }
      const pieces: PhrasingContent[] = [];
      let at = start;
      for (const label of overlapping) {
        if (label.from >= start) {
          pieces.push(
            { type: 'text', value: joined.slice(at, label.from) },
            citationNode(label.index),
          );
        }
        at = label.to;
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
        (child.type === 'link' && isLiteralAutolink(child, markdown))
      ) {
        if (run.length === 0 && child.position) {
          runStart = offset(child, 'start');
        }
        run.push(child);
        continue;
      }
      flush(offset(child, 'start'));
      runStart = offset(child, 'end');
      if (child.type === 'html') {
        const value = child.value.replace(MODEL_WRITTEN_TAG, '');
        if (value.trim() !== '') {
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

  return (tree, file) => cite(tree, false, String(file).replace(/^\uFEFF/, ''));
}
