'use client';

import { useEffect, useState } from 'react';

import {
  addContact,
  searchContacts,
  setDealBroughtBy,
} from '@odb/deals/server';
import { Button } from '@odb/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@odb/ui/card';
import { Input } from '@odb/ui/input';

import { useRefusableAction } from './use-refusable-action';

type Found = Awaited<ReturnType<typeof searchContacts>>;

export type ContactOption = Found['contacts'][number];

type Contact = Pick<ContactOption, 'name' | 'email'>;

const TYPING_PAUSE_MS = 200;

function label(contact: Contact) {
  return contact.name ?? contact.email;
}

export function DealBroughtBy({
  accountId,
  dealId,
  broughtBy,
  canEdit,
}: {
  accountId: string;
  dealId: string;
  broughtBy: Contact | null;
  canEdit: boolean;
}) {
  const { refusal, pending, run } = useRefusableAction();

  function save(contactId: string | null) {
    run(() => setDealBroughtBy({ deal_id: dealId, contact_id: contactId }));
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Brought by</CardTitle>
      </CardHeader>
      <CardContent className={'flex flex-col gap-2 text-sm'}>
        {canEdit ? (
          <BroughtByPicker
            accountId={accountId}
            broughtBy={broughtBy}
            disabled={pending}
            onChange={(contact) => save(contact && contact.id)}
          />
        ) : (
          <span>{broughtBy ? label(broughtBy) : 'Not set'}</span>
        )}
        {refusal ? (
          <p role={'alert'} className={'text-destructive'}>
            {refusal}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}

export function BroughtByPicker({
  accountId,
  broughtBy,
  disabled,
  onChange,
}: {
  accountId: string;
  broughtBy: Contact | null;
  disabled: boolean;
  onChange: (contact: ContactOption | null) => void;
}) {
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<Found | null>(null);
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    if (query.trim() === '') {
      return;
    }

    let superseded = false;
    const timer = setTimeout(async () => {
      const result = await searchContacts({ account_id: accountId, query });

      if (!superseded) {
        setFound(result);
      }
    }, TYPING_PAUSE_MS);

    return () => {
      superseded = true;
      clearTimeout(timer);
    };
  }, [accountId, query]);

  function changeQuery(next: string) {
    setQuery(next);
    setAdding(false);

    if (next.trim() === '') {
      setFound(null);
    }
  }

  function pick(contact: ContactOption) {
    changeQuery('');
    onChange(contact);
  }

  return (
    <div className={'flex flex-col gap-2 text-sm'}>
      <div className={'flex items-center gap-2'}>
        <span>{broughtBy ? label(broughtBy) : 'Not set'}</span>
        {broughtBy ? (
          <Button
            type={'button'}
            size={'sm'}
            variant={'ghost'}
            disabled={disabled}
            aria-label={'Clear who brought the deal'}
            onClick={() => onChange(null)}
          >
            Clear
          </Button>
        ) : null}
      </div>
      <Input
        aria-label={'Search contacts'}
        placeholder={'Search contacts'}
        className={'max-w-sm'}
        value={query}
        onChange={(event) => changeQuery(event.target.value)}
        onKeyDown={keepEnterFromSubmitting}
      />
      {found?.contacts.length === 0 ? (
        <p className={'text-muted-foreground'}>No contacts found</p>
      ) : null}
      {found?.contacts.length ? (
        <ul className={'flex flex-col gap-1'}>
          {found.contacts.map((contact) => (
            <li
              key={contact.id}
              className={'flex flex-wrap items-center gap-2'}
            >
              <span className={'font-medium'}>{label(contact)}</span>
              <span className={'text-muted-foreground'}>
                {[contact.company, contact.name && contact.email]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
              <Button
                type={'button'}
                size={'sm'}
                variant={'outline'}
                disabled={disabled}
                aria-label={`Choose ${label(contact)}`}
                onClick={() => pick(contact)}
              >
                Choose
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {found?.canAdd && !adding ? (
        <Button
          type={'button'}
          size={'sm'}
          variant={'outline'}
          className={'self-start'}
          aria-label={'Add new contact'}
          onClick={() => setAdding(true)}
        >
          Add new contact
        </Button>
      ) : null}
      {adding ? (
        <NewContact accountId={accountId} initialName={query} onAdded={pick} />
      ) : null}
    </div>
  );
}

function NewContact({
  accountId,
  initialName,
  onAdded,
}: {
  accountId: string;
  initialName: string;
  onAdded: (contact: ContactOption) => void;
}) {
  const { refusal, pending, run } = useRefusableAction();
  const [fields, setFields] = useState({
    name: initialName,
    company: '',
    email: '',
    phone: '',
  });

  function field(key: keyof typeof fields, placeholder: string) {
    return (
      <Input
        aria-label={`New contact ${key}`}
        placeholder={placeholder}
        value={fields[key]}
        onChange={(event) =>
          setFields({ ...fields, [key]: event.target.value })
        }
        onKeyDown={keepEnterFromSubmitting}
      />
    );
  }

  return (
    <div className={'flex max-w-sm flex-col gap-2'}>
      {field('name', 'Name')}
      {field('company', 'Company')}
      {field('email', 'Email')}
      {field('phone', 'Phone')}
      <Button
        type={'button'}
        size={'sm'}
        className={'self-start'}
        disabled={pending}
        aria-label={'Save new contact'}
        onClick={() =>
          run(() => addContact({ account_id: accountId, ...fields }), onAdded)
        }
      >
        Save contact
      </Button>
      {refusal ? (
        <p role={'alert'} className={'text-destructive'}>
          {refusal}
        </p>
      ) : null}
    </div>
  );
}

function keepEnterFromSubmitting(event: React.KeyboardEvent) {
  if (event.key === 'Enter') {
    event.preventDefault();
  }
}
