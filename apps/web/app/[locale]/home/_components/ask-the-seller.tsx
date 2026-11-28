'use client';

import { useId, useState, useTransition } from 'react';

import { useRouter } from 'next/navigation';

import {
  askSeller,
  askSellerAboutLenderAsk,
} from '@odb/seller-rooms/questions/actions.ts';
import { Button } from '@odb/ui/button';
import { Input } from '@odb/ui/input';
import { Label } from '@odb/ui/label';
import { Textarea } from '@odb/ui/textarea';

type Outcome = { tone: 'done' | 'problem'; text: string } | null;

export function AskTheSeller({
  initial,
  onSent,
  onCancel,
  ...target
}: ({ lenderAskId: string } | { dealId: string }) & {
  initial?: { title: string; body: string };
  onSent?: () => void;
  onCancel?: () => void;
}) {
  const router = useRouter();
  const id = useId();
  const [isOpen, setIsOpen] = useState(initial !== undefined);
  const [title, setTitle] = useState(initial?.title ?? '');
  const [body, setBody] = useState(initial?.body ?? '');
  const [outcome, setOutcome] = useState<Outcome>(null);
  const [isSending, startSending] = useTransition();

  function send() {
    startSending(async () => {
      const wording = { title, body };
      const result =
        'lenderAskId' in target
          ? await askSellerAboutLenderAsk({
              lenderAskId: target.lenderAskId,
              ...wording,
            })
          : await askSeller({ dealId: target.dealId, ...wording });

      if (result.ok) {
        setTitle('');
        setBody('');
        setOutcome({ tone: 'done', text: 'Asked in the seller room' });
        onSent?.();
        router.refresh();
      } else {
        setOutcome({ tone: 'problem', text: result.refusal });
      }
    });
  }

  if (!isOpen) {
    return (
      <Button
        type={'button'}
        variant={'outline'}
        className={'w-fit'}
        onClick={() => setIsOpen(true)}
      >
        Ask the seller
      </Button>
    );
  }

  return (
    <div className={'flex flex-col gap-2'}>
      {'lenderAskId' in target ? (
        <p className={'text-muted-foreground text-sm'}>
          Write it in your own words. The seller never sees which lender asked.
        </p>
      ) : null}
      <Label htmlFor={`${id}-title`}>Question for the seller</Label>
      <Input
        id={`${id}-title`}
        value={title}
        onChange={(event) => setTitle(event.target.value)}
      />
      <Label htmlFor={`${id}-body`}>Details</Label>
      <Textarea
        id={`${id}-body`}
        value={body}
        onChange={(event) => setBody(event.target.value)}
      />
      <div className={'flex items-center gap-3'}>
        <Button
          type={'button'}
          onClick={send}
          disabled={isSending || title.trim() === ''}
        >
          Send to the seller room
        </Button>
        {onCancel ? (
          <Button type={'button'} variant={'ghost'} onClick={onCancel}>
            Cancel
          </Button>
        ) : null}
        {outcome ? (
          <span
            role={outcome.tone === 'problem' ? 'alert' : 'status'}
            className={
              outcome.tone === 'problem'
                ? 'text-destructive text-sm'
                : 'text-muted-foreground text-sm'
            }
          >
            {outcome.text}
          </span>
        ) : null}
      </div>
    </div>
  );
}
