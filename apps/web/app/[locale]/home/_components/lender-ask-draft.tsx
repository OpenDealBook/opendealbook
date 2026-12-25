'use client';

import {
  type Ref,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';

import { useLocale, useTranslations } from 'next-intl';

import type { DocumentCitation } from '@odb/ai/citations';
import type { Enums, Tables } from '@odb/supabase';
import { getSupabaseBrowserClient } from '@odb/supabase/client';
import { Button } from '@odb/ui/button';
import { Spinner } from '@odb/ui/spinner';

import type {
  LenderAskDraftErrorCode,
  LenderAskDraftStreamError,
} from '../../../api/ai/lender-ask-draft/codes';
import {
  ConnectionLost,
  asConnectionLost,
  sseEvents,
} from '../_lib/sse-events';
import { AskTheSeller } from './ask-the-seller';
import { LenderFileLink } from './lender-file-link';

type FinishedDraft = Omit<
  Tables<'lender_ask_ai_draft'>,
  'citations' | 'status'
> & {
  status: 'ready' | 'credits_ran_out' | 'failed';
  citations: DocumentCitation[];
};

type DraftEvent =
  | { event: 'done'; data: FinishedDraft }
  | { event: 'error'; data: { code: LenderAskDraftStreamError } };

export interface ComposerDraft {
  id: string;
  text: string;
  files: { documentId: string; name: string }[];
}

type Ended = 'closed' | 'withdrawn';

type Shown =
  | { kind: 'idle' }
  | { kind: 'drafting' }
  | { kind: 'waiting' }
  | { kind: 'confirm'; draft: ComposerDraft }
  | { kind: 'not_found' }
  | { kind: 'asking_seller' }
  | { kind: 'asked_seller'; hasText: boolean }
  | { kind: 'ended'; as: Ended | 'refused'; discarded?: string }
  | { kind: 'problem'; message: string };

export interface DraftControl {
  sendSettled: () => void;
}

const DROPPED_WHEN_ENDED: ReadonlySet<Shown['kind']> = new Set([
  'confirm',
  'not_found',
  'asking_seller',
  'asked_seller',
]);

const ERRORS: Record<Exclude<LenderAskDraftErrorCode, 'ask_closed'>, string> = {
  unauthenticated: 'errors.unauthenticated',
  invalid_request: 'errors.notMade',
  unknown_locale: 'errors.notMade',
  ask_not_found: 'errors.askNotFound',
  team_read_only: 'errors.teamReadOnly',
  connect_ai_provider: 'errors.connectAiProvider',
  form_ask: 'errors.formAsk',
  attachments_processing: 'errors.attachmentsProcessing',
  already_running: 'errors.alreadyRunning',
  save_failed: 'errors.saveFailed',
  stream_failed: 'errors.notMade',
};

export async function markDraft(
  id: string,
  status: Extract<Enums<'lender_ask_ai_draft_status'>, 'used' | 'discarded'>,
) {
  const { error } = await getSupabaseBrowserClient().rpc(
    'mark_lender_ask_ai_draft',
    { p_draft_id: id, p_status: status },
  );
  if (error) {
    console.error(error);
  }
}

function composerDraft(finished: FinishedDraft): ComposerDraft {
  return {
    id: finished.id,
    text: finished.body!,
    files: finished.suggested_document_ids.map((documentId) => ({
      documentId,
      name: finished.citations.find(
        (citation) => citation.documentId === documentId,
      )!.documentName,
    })),
  };
}

function refusalMessage(code: string): string {
  return Object.hasOwn(ERRORS, code)
    ? ERRORS[code as keyof typeof ERRORS]
    : 'errors.notMade';
}

export function LenderAskDraft({
  ref,
  roomId,
  ask,
  canDraft,
  composerText,
  draftInComposer,
  repliesSent,
  isSending,
  onFill,
}: {
  ref: Ref<DraftControl>;
  roomId: string;
  ask: { id: string; title: string; status: Enums<'lender_ask_status'> };
  canDraft: boolean;
  composerText: string;
  draftInComposer: ComposerDraft | null;
  repliesSent: number;
  isSending: boolean;
  onFill: (draft: ComposerDraft) => void;
}) {
  const t = useTranslations('lenderAskDraft');
  const locale = useLocale();
  const ended: Ended | null =
    ask.status === 'closed' || ask.status === 'withdrawn' ? ask.status : null;
  const [shown, setShown] = useState<Shown>({ kind: 'idle' });
  const [seen, setSeen] = useState({ status: ask.status, repliesSent });
  if (seen.status !== ask.status || seen.repliesSent !== repliesSent) {
    setSeen({ status: ask.status, repliesSent });
    if (ended && DROPPED_WHEN_ENDED.has(shown.kind)) {
      setShown({
        kind: 'ended',
        as: ended,
        ...(shown.kind === 'confirm' ? { discarded: shown.draft.id } : {}),
      });
    } else if (!ended && shown.kind === 'ended') {
      setShown({ kind: 'idle' });
    }
  }
  const inFlight = useRef<AbortController | null>(null);
  const held = useRef<{
    finished: FinishedDraft;
    repliesSentBefore: number;
  } | null>(null);
  const latest = useRef({
    composerText,
    draftInComposer,
    repliesSent,
    isSending,
    ended,
  });

  useEffect(() => {
    latest.current = {
      composerText,
      draftInComposer,
      repliesSent,
      isSending,
      ended,
    };
  });

  useEffect(() => () => inFlight.current?.abort(), []);

  useEffect(
    () => () => {
      const left = latest.current.draftInComposer;
      if (left && latest.current.ended && !latest.current.isSending) {
        void markDraft(left.id, 'discarded');
      }
    },
    [],
  );

  function fill(draft: ComposerDraft) {
    const replaced = latest.current.draftInComposer;
    if (replaced) {
      void markDraft(replaced.id, 'discarded');
    }
    onFill(draft);
    setShown({ kind: 'idle' });
  }

  function arrived(finished: FinishedDraft, repliesSentBefore: number) {
    if (finished.status !== 'ready') {
      setShown({ kind: 'problem', message: `noDraft.${finished.status}` });
      return;
    }
    if (latest.current.ended) {
      if (!finished.not_found) {
        void markDraft(finished.id, 'discarded');
      }
      setShown({ kind: 'ended', as: latest.current.ended });
      return;
    }
    if (finished.not_found) {
      setShown({ kind: 'not_found' });
      return;
    }
    if (latest.current.isSending) {
      held.current = { finished, repliesSentBefore };
      setShown({ kind: 'waiting' });
      return;
    }
    const draft = composerDraft(finished);
    const { composerText: typed, draftInComposer: currentDraft } =
      latest.current;
    if (
      latest.current.repliesSent === repliesSentBefore &&
      (typed.trim() === '' || typed === currentDraft?.text)
    ) {
      fill(draft);
    } else {
      setShown({ kind: 'confirm', draft });
    }
  }

  useImperativeHandle(ref, () => ({
    sendSettled: () => {
      latest.current.isSending = false;
      const waiting = held.current;
      held.current = null;
      if (waiting) {
        arrived(waiting.finished, waiting.repliesSentBefore);
      }
    },
  }));

  useEffect(() => {
    if (shown.kind === 'ended' && shown.discarded) {
      void markDraft(shown.discarded, 'discarded');
    }
  }, [shown]);

  async function draftProblem(
    signal: AbortSignal,
    repliesSentBefore: number,
  ): Promise<Shown | null> {
    const response = await fetch('/api/ai/lender-ask-draft', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ askId: ask.id, locale }),
      signal,
    }).catch(asConnectionLost);
    if (!response.ok) {
      const refused = (await response.json().catch(() => {
        throw new ConnectionLost();
      })) as { code: string };
      return refused.code === 'ask_closed'
        ? { kind: 'ended', as: 'refused' }
        : { kind: 'problem', message: refusalMessage(refused.code) };
    }
    for await (const { event, data } of sseEvents<DraftEvent>(response.body!)) {
      if (event === 'done') {
        arrived(data, repliesSentBefore);
        return null;
      }
      if (event === 'error') {
        return { kind: 'problem', message: refusalMessage(data.code) };
      }
    }
    throw new ConnectionLost();
  }

  async function requestDraft() {
    const controller = new AbortController();
    inFlight.current = controller;
    setShown({ kind: 'drafting' });
    try {
      const problem = await draftProblem(
        controller.signal,
        latest.current.repliesSent,
      );
      if (problem) {
        setShown(problem);
      }
    } catch (failure) {
      if (controller.signal.aborted) {
        return;
      }
      if (failure instanceof ConnectionLost) {
        setShown({ kind: 'problem', message: 'connectionLost' });
      } else {
        console.error(failure);
        setShown({ kind: 'problem', message: 'errors.notMade' });
      }
    }
  }

  return (
    <div className={'flex flex-col gap-2 text-sm'}>
      {canDraft &&
      !ended &&
      (shown.kind === 'idle' ||
        shown.kind === 'problem' ||
        shown.kind === 'ended' ||
        (shown.kind === 'asked_seller' && !shown.hasText)) ? (
        <Button
          type={'button'}
          variant={'outline'}
          size={'sm'}
          className={'w-fit'}
          disabled={isSending}
          onClick={() => void requestDraft()}
        >
          {draftInComposer ? t('redraft') : t('draft')}
        </Button>
      ) : null}
      {shown.kind === 'drafting' ? (
        <p
          role={'status'}
          className={'text-muted-foreground flex items-center gap-2'}
        >
          <Spinner aria-hidden />
          {t('drafting')}
        </p>
      ) : null}
      {shown.kind === 'waiting' ? (
        <p role={'status'} className={'text-muted-foreground'}>
          {t('ready')}
        </p>
      ) : null}
      {shown.kind === 'problem' || shown.kind === 'ended' ? (
        <p role={'alert'} className={'text-destructive'}>
          {shown.kind === 'ended' ? t(`ended.${shown.as}`) : t(shown.message)}
        </p>
      ) : null}
      {shown.kind === 'confirm' ? (
        <div className={'flex flex-wrap items-center gap-2'}>
          <span>{t('confirmReplace')}</span>
          <Button
            type={'button'}
            size={'sm'}
            disabled={isSending}
            onClick={() => fill(shown.draft)}
          >
            {t('replace')}
          </Button>
          <Button
            type={'button'}
            size={'sm'}
            variant={'ghost'}
            onClick={() => {
              void markDraft(shown.draft.id, 'discarded');
              setShown({ kind: 'idle' });
            }}
          >
            {t('keep')}
          </Button>
        </div>
      ) : null}
      {shown.kind === 'not_found' ? (
        <div className={'flex flex-wrap items-center gap-2'}>
          <span className={'text-muted-foreground'}>{t('notFound')}</span>
          <Button
            type={'button'}
            size={'sm'}
            variant={'outline'}
            onClick={() => setShown({ kind: 'asking_seller' })}
          >
            {t('askSeller')}
          </Button>
          <Button
            type={'button'}
            size={'sm'}
            variant={'ghost'}
            onClick={() => setShown({ kind: 'idle' })}
          >
            {t('dismiss')}
          </Button>
        </div>
      ) : null}
      {shown.kind === 'asking_seller' || shown.kind === 'asked_seller' ? (
        <div
          onChange={(event) => {
            const { currentTarget } = event;
            if (shown.kind === 'asked_seller') {
              setShown({
                kind: 'asked_seller',
                hasText: [
                  ...currentTarget.querySelectorAll<
                    HTMLInputElement | HTMLTextAreaElement
                  >('input, textarea'),
                ].some((each) => each.value.trim() !== ''),
              });
            }
          }}
        >
          <AskTheSeller
            lenderAskId={ask.id}
            initial={{ title: ask.title, body: '' }}
            onSent={() => setShown({ kind: 'asked_seller', hasText: false })}
            onCancel={() => setShown({ kind: 'idle' })}
          />
        </div>
      ) : null}
      {ended && composerText.trim() !== '' ? (
        <p role={'status'}>{t(`reopens.${ended}`)}</p>
      ) : null}
      {draftInComposer && draftInComposer.files.length > 0 ? (
        <div className={'flex flex-col gap-1'}>
          <span className={'text-muted-foreground'}>{t('files')}</span>
          <ul className={'flex flex-col gap-1'}>
            {draftInComposer.files.map((file) => (
              <li
                key={file.documentId}
                className={'flex flex-wrap items-center gap-2'}
              >
                <LenderFileLink
                  source={{ roomId }}
                  documentId={file.documentId}
                  fileName={file.name}
                  downloadLabel={t('download', { name: file.name })}
                />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
