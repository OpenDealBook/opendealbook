'use client';

import { useTranslations } from 'next-intl';

import { citationLabel } from '@odb/ai/citations';
import type { CounselAnswerCheck as Check } from '@odb/seller-rooms/questions/queries.ts';
import { Badge } from '@odb/ui/badge';

import {
  CheckFindings,
  type Finding,
} from '../../../home/_components/seller-answer-check';
import { counselFilePath } from '../data-room/file-path';

function Result({ dealId, check }: { dealId: string; check: Check }) {
  const t = useTranslations('sellerAnswerCheck.counsel');
  const scan = useTranslations('dealAsk.citation');

  function citations(finding: Finding) {
    return finding.citations.map((citation, index) => (
      <Badge key={index} asChild variant={'secondary'}>
        <a href={counselFilePath(dealId, citation.documentId)}>
          {citationLabel(citation)}
          {citation.fromOcr ? (
            <>
              <span className={'sr-only'}>{', '}</span>
              <span className={'ml-1.5 text-[0.625rem] uppercase opacity-80'}>
                {scan('fromScan')}
              </span>
            </>
          ) : null}
        </a>
      </Badge>
    ));
  }

  switch (check.status) {
    case 'running':
      return <p>{t('running')}</p>;
    case 'failed':
    case 'credits_ran_out':
      return <p>{t('unfinished')}</p>;
    case 'checked':
      return <CheckFindings check={check} citations={citations} />;
  }
}

export function CounselAnswerCheck({
  dealId,
  check,
}: {
  dealId: string;
  check: Check;
}) {
  return (
    <div
      data-answer-check
      className={'flex flex-col gap-2 rounded-md border p-3 text-sm'}
    >
      <Result dealId={dealId} check={check} />
    </div>
  );
}
