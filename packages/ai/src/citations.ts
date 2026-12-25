export interface CitedDocument {
  documentId: string;
  documentName: string;
  version: number;
}

export type DocumentCitation = CitedDocument & {
  excerpt?: string;
  fromOcr: boolean;
} & (
    | { pageFrom: number; pageTo: number }
    | { sheet: string; cellRange: string }
  );

const CONTROL_OR_LINE_BREAK = /[\p{Cc}\u2028\u2029]/gu;

export function oneLine(name: string): string {
  return name.replace(CONTROL_OR_LINE_BREAK, ' ');
}

export function escapedForLabel(name: string): string {
  return oneLine(name).replaceAll('[', '(').replaceAll(']', ')');
}

export function citationRange(citation: DocumentCitation): string {
  if ('sheet' in citation) {
    return `${citation.sheet}!${citation.cellRange}`;
  }
  return citation.pageFrom === citation.pageTo
    ? `p. ${citation.pageFrom}`
    : `p. ${citation.pageFrom}-${citation.pageTo}`;
}

export function citationTitle(citation: DocumentCitation): string {
  return `${citation.documentName} v${citation.version}, ${citationRange(citation)}`;
}

export function citationLabel(citation: DocumentCitation): string {
  return escapedForLabel(citationTitle(citation));
}

export const BRACKETED_TEXT = / ?\[([^[\]\n\r\u2028\u2029]+)\]/g;
const DRAFT_LABEL =
  /^.+ v\d+(?:, (?:p\. \d+(?:-\d+)?|.+![A-Z]+\d+(?::[A-Z]+\d+)?))?$/;

export function withoutDraftLabels(text: string): string {
  return text.replace(BRACKETED_TEXT, (whole, label: string) =>
    DRAFT_LABEL.test(label) ? '' : whole,
  );
}
