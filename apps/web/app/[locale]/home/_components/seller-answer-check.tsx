'use client';

import { type ReactNode, useEffect, useRef, useState } from 'react';

import { useParams, useRouter } from 'next/navigation';

import { useLocale, useTranslations } from 'next-intl';

import type { AnswerCheck } from '@odb/ai/server';
import type {
  SellerAnswerCheck,
  TeamQuestion,
} from '@odb/seller-rooms/questions/queries.ts';
import { getSupabaseBrowserClient } from '@odb/supabase/client';
import { Badge } from '@odb/ui/badge';
import { Button } from '@odb/ui/button';
import { Spinner } from '@odb/ui/spinner';

import { AnswerCitations, Citation } from './ai-citation';
import { AskTheSeller } from './ask-the-seller';

export type Finding = AnswerCheck['findings'][number];
type CheckView = Pick<
  SellerAnswerCheck,
  'status' | 'overall' | 'findings' | 'failure_reason' | 'stale'
> &
  Partial<Pick<SellerAnswerCheck, 'follow_up'>>;

const TITLE_MAX = 300;
type Variant = 'secondary' | 'destructive' | 'outline';

type CheckEvent =
  | { event: 'progress'; data: unknown }
  | { event: 'done'; data: Omit<SellerAnswerCheck, 'stale' | 'readable'> }
  | { event: 'error'; data: { code: string } };

const OVERALL_VARIANT: Record<
  NonNullable<SellerAnswerCheck['overall']>,
  Variant
> = {
  consistent: 'secondary',
  contradicted: 'destructive',
  unsupported: 'outline',
  no_evidence: 'outline',
  no_claims: 'outline',
};

const VERDICT_VARIANT: Record<Finding['verdict'], Variant> = {
  supported: 'secondary',
  contradicted: 'destructive',
  unsupported: 'outline',
};

class ConnectionLost extends Error {}

function dropped(failure: unknown): never {
  throw failure instanceof TypeError ? new ConnectionLost() : failure;
}

async function* checkEvents(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<CheckEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  for (;;) {
    const { value, done } = await reader.read().catch(dropped);
    if (done) {
      return;
    }
    buffered += decoder.decode(value, { stream: true });
    const blocks = buffered.split('\n\n');
    buffered = blocks.pop()!;
    for (const block of blocks) {
      const event = /^event: (.*)$/m.exec(block)![1];
      const [, data] = /^data: (.*)$/m.exec(block)!;
      yield { event, data: JSON.parse(data!) } as CheckEvent;
    }
  }
}

function TeamCitations({
  finding,
  readable,
}: {
  finding: Finding;
  readable: Record<string, number>;
}) {
  const { id: dealId } = useParams<{ id: string }>();

  return (
    <AnswerCitations value={{ dealId, citations: finding.citations, readable }}>
      {finding.citations.map((_, cited) => (
        <Citation key={cited} index={cited} />
      ))}
    </AnswerCitations>
  );
}

export function CheckFindings({
  check,
  citations,
}: {
  check: CheckView;
  citations?: (finding: Finding) => ReactNode;
}) {
  const t = useTranslations('sellerAnswerCheck');

  return (
    <>
      <div className={'flex flex-wrap items-center gap-2'}>
        <Badge data-overall variant={OVERALL_VARIANT[check.overall!]}>
          {t(`overall.${check.overall}`)}
        </Badge>
        {check.stale ? (
          <span className={'text-muted-foreground text-xs'}>{t('stale')}</span>
        ) : null}
      </div>
      <ul className={'flex flex-col gap-3'}>
        {(check.findings as unknown as Finding[]).map((finding, index) => (
          <li key={index} data-claim className={'flex flex-col gap-1'}>
            <div className={'flex flex-wrap items-baseline gap-2'}>
              <Badge data-verdict variant={VERDICT_VARIANT[finding.verdict]}>
                {t(`verdict.${finding.verdict}`)}
              </Badge>
              <span data-claim-text>{finding.claim}</span>
            </div>
            {citations && finding.citations.length > 0 ? (
              <p className={'flex flex-wrap items-center gap-1'}>
                {finding.verdict === 'unsupported' ? (
                  <span className={'text-muted-foreground text-xs'}>
                    {t('notEvidence')}
                  </span>
                ) : null}
                {citations(finding)}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
      {check.follow_up ? (
        <div className={'flex flex-col gap-1'}>
          <p className={'text-muted-foreground text-xs font-medium'}>
            {t('followUp')}
          </p>
          <p className={'whitespace-pre-wrap'}>{check.follow_up}</p>
        </div>
      ) : null}
    </>
  );
}

function Checking() {
  const t = useTranslations('sellerAnswerCheck');

  return (
    <p
      role={'status'}
      className={'text-muted-foreground flex items-center gap-2'}
    >
      <Spinner aria-hidden />
      {t('checking')}
    </p>
  );
}

function TeamResult({
  check,
  fresh,
}: {
  check: SellerAnswerCheck;
  fresh: boolean;
}) {
  const t = useTranslations('sellerAnswerCheck');

  switch (check.status) {
    case 'running':
      return <Checking />;
    case 'credits_ran_out':
      return <p>{t('failure.credits_ran_out')}</p>;
    case 'failed':
      return <p>{t(`failure.${check.failure_reason}`)}</p>;
    case 'checked':
      return (
        <CheckFindings
          check={check}
          citations={
            fresh
              ? undefined
              : (finding) => (
                  <TeamCitations finding={finding} readable={check.readable} />
                )
          }
        />
      );
  }
}

function followUpTitle(title: string): string {
  const prefix = 'Follow-up: ';
  return prefix + title.slice(0, TITLE_MAX - prefix.length);
}

export function SellerAnswerCheckPanel({
  question,
}: {
  question: TeamQuestion;
}) {
  const t = useTranslations('sellerAnswerCheck');
  const locale = useLocale();
  const router = useRouter();
  const { id: dealId } = useParams<{ id: string }>();
  const [running, setRunning] = useState(false);
  const [local, setLocal] = useState<SellerAnswerCheck | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [sentHere, setSentHere] = useState<string | null>(null);
  const inFlight = useRef<AbortController | null>(null);
  const latest = question.messages.at(-1);
  const shown =
    local && local.created_at > (question.check?.created_at ?? '')
      ? local
      : question.check;
  const offered =
    latest?.side === 'seller' &&
    latest.body.trim() !== '' &&
    !running &&
    shown?.status !== 'running' &&
    (shown === null || shown.status !== 'checked' || shown.stale);
  const current =
    !running &&
    shown?.status === 'checked' &&
    shown.message_id === latest?.id &&
    !shown.stale
      ? shown
      : null;
  const sent =
    current !== null &&
    (current.follow_up_sent_at !== null || sentHere === current.id);
  const followUp = current && !sent ? current.follow_up : null;

  useEffect(() => () => inFlight.current?.abort(), []);

  async function outcome(
    messageId: string,
    signal: AbortSignal,
  ): Promise<string | null> {
    const response = await fetch('/api/ai/seller-answer-check', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messageId, locale }),
      signal,
    }).catch(dropped);
    if (!response.ok) {
      return response.json().then(
        (refusal: { code: string }) => refusal.code,
        () => 'unknown',
      );
    }
    for await (const { event, data } of checkEvents(response.body!)) {
      if (event === 'done') {
        setLocal({
          ...data,
          stale: false,
          readable: {},
          follow_up_sent_at: null,
        });
        return null;
      }
      if (event === 'error') {
        return data.code;
      }
    }
    return 'connection_lost';
  }

  async function markSent(checkId: string) {
    const { error: notMarked } = await getSupabaseBrowserClient().rpc(
      'mark_seller_answer_check_follow_up_sent',
      { p_check_id: checkId },
    );
    if (notMarked) {
      console.error(notMarked);
    }
    router.refresh();
  }

  async function check(messageId: string) {
    const controller = new AbortController();
    inFlight.current = controller;
    setError(null);
    setRunning(true);
    try {
      const result = await outcome(messageId, controller.signal);
      if (!controller.signal.aborted) {
        setError(result);
      }
    } catch (failure) {
      if (controller.signal.aborted) {
        return;
      }
      if (failure instanceof ConnectionLost) {
        setError('connection_lost');
      } else {
        console.error(failure);
        setError('unknown');
      }
    } finally {
      setRunning(false);
      if (!controller.signal.aborted) {
        router.refresh();
      }
    }
  }

  if (!shown && !offered && !running) {
    return null;
  }

  return (
    <div
      data-answer-check
      className={'flex flex-col gap-2 rounded-md border p-3 text-sm'}
    >
      <div aria-live={'polite'} className={'flex flex-col gap-2'}>
        {running ? (
          <Checking />
        ) : shown ? (
          <TeamResult check={shown} fresh={shown === local} />
        ) : null}
      </div>
      {error ? (
        <p role={'alert'} className={'text-destructive'}>
          {t(`errors.${error}`)}
        </p>
      ) : null}
      <div className={'flex flex-wrap gap-2'}>
        {offered ? (
          <Button
            type={'button'}
            variant={'outline'}
            size={'sm'}
            onClick={() => void check(latest.id)}
          >
            {shown?.stale ? t('recheck') : t('check')}
          </Button>
        ) : null}
        {followUp && !asking ? (
          <Button
            type={'button'}
            variant={'outline'}
            size={'sm'}
            onClick={() => setAsking(true)}
          >
            {t('askSeller')}
          </Button>
        ) : null}
      </div>
      {sent ? (
        <p role={'status'} className={'text-muted-foreground'}>
          {t('followUpSent')}
        </p>
      ) : null}
      {current && followUp && asking ? (
        <AskTheSeller
          dealId={dealId}
          initial={{ title: followUpTitle(question.title), body: followUp }}
          onCancel={() => setAsking(false)}
          onSent={() => {
            setSentHere(current.id);
            setAsking(false);
            void markSent(current.id);
          }}
        />
      ) : null}
    </div>
  );
}
