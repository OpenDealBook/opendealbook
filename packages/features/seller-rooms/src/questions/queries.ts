import type { SupabaseClient } from '@supabase/supabase-js';

import type { Database, Enums, Tables } from '@odb/supabase';

type Client = SupabaseClient<Database>;

export interface QuestionMessage {
  id: string;
  side: Enums<'seller_side'>;
  body: string;
  createdAt: string;
}

export interface QuestionFile {
  documentId: string;
  name: string;
  side: Enums<'seller_side'>;
}

export interface RoomQuestion {
  id: string;
  title: string;
  body: string | null;
  status: Enums<'seller_room_question_status'>;
  createdAt: string;
  messages: QuestionMessage[];
  files: QuestionFile[];
}

type CheckRow = Pick<
  Tables<'seller_answer_check'>,
  | 'id'
  | 'question_id'
  | 'message_id'
  | 'status'
  | 'overall'
  | 'findings'
  | 'follow_up'
  | 'failure_reason'
  | 'created_at'
  | 'follow_up_sent_at'
> & { stale: boolean };

export type SellerAnswerCheck = CheckRow & {
  readable: Record<string, number>;
};

const RUNNING_LIMIT_MS = 10 * 60_000;

export function checkAsOf<
  C extends Pick<CheckRow, 'status' | 'failure_reason' | 'created_at'>,
>(check: C, now: number): C {
  return check.status === 'running' &&
    now - Date.parse(check.created_at) > RUNNING_LIMIT_MS
    ? { ...check, status: 'failed', failure_reason: 'interrupted' }
    : check;
}

export type CounselAnswerCheck = Pick<
  CheckRow,
  'status' | 'overall' | 'findings' | 'failure_reason' | 'stale'
>;

export async function loadCounselAnswerChecks(
  client: Client,
  dealId: string,
): Promise<Record<string, CounselAnswerCheck>> {
  const { data: checks } = await client
    .rpc('buyer_counsel_seller_answer_checks', { deal_id: dealId })
    .throwOnError();
  const now = Date.now();
  const newest: Record<string, CounselAnswerCheck> = {};

  for (const check of checks) {
    if (!(check.question_id in newest)) {
      const shown = checkAsOf(check, now);
      newest[check.question_id] = {
        status: shown.status,
        overall: shown.overall,
        findings: shown.findings,
        failure_reason: shown.failure_reason,
        stale: shown.stale,
      };
    }
  }

  return newest;
}

export interface TeamQuestion extends RoomQuestion {
  fromLenderAsk: boolean;
  check: SellerAnswerCheck | null;
}

const QUESTION_COLUMNS =
  'id, title, body, status, created_at, seller_room_question_message(id, side, body, created_at), seller_room_question_file(dr_document_id, side)';

async function threads(client: Client, roomId: string) {
  const { data: questions } = await client
    .from('seller_room_question')
    .select(QUESTION_COLUMNS)
    .eq('room_id', roomId)
    .order('created_at', { ascending: false })
    .throwOnError();

  const documentIds = questions.flatMap((question) =>
    question.seller_room_question_file.map((file) => file.dr_document_id),
  );

  const { data: documents } = await client
    .from('dr_document')
    .select('id, name')
    .in('id', documentIds)
    .throwOnError();

  const nameOf = new Map(
    documents.map((document) => [document.id, document.name]),
  );

  return questions.map(
    (question): RoomQuestion => ({
      id: question.id,
      title: question.title,
      body: question.body,
      status: question.status,
      createdAt: question.created_at,
      messages: question.seller_room_question_message
        .map((message) => ({
          id: message.id,
          side: message.side,
          body: message.body,
          createdAt: message.created_at,
        }))
        .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt)),
      files: question.seller_room_question_file.flatMap((file) => {
        const name = nameOf.get(file.dr_document_id);

        return name
          ? [{ documentId: file.dr_document_id, name, side: file.side }]
          : [];
      }),
    }),
  );
}

export async function loadRoomQuestions(
  client: Client,
  roomId: string,
): Promise<RoomQuestion[]> {
  return threads(client, roomId);
}

export async function loadQuestionAskers(
  admin: Client,
  roomId: string,
): Promise<Record<string, string>> {
  const { data: questions } = await admin
    .from('seller_room_question')
    .select('id, created_by')
    .eq('room_id', roomId)
    .throwOnError();

  const { data: askers } = await admin
    .from('accounts')
    .select('primary_owner_user_id, name')
    .eq('is_personal_account', true)
    .in(
      'primary_owner_user_id',
      questions.map((question) => question.created_by!),
    )
    .throwOnError();

  const nameOf = new Map(
    askers.map((asker) => [asker.primary_owner_user_id, asker.name]),
  );

  return Object.fromEntries(
    questions.map((question) => [
      question.id,
      nameOf.get(question.created_by!)!,
    ]),
  );
}

export async function loadTeamQuestions(
  client: Client,
  dealId: string,
): Promise<TeamQuestion[]> {
  const { data: roomId } = await client
    .rpc('seller_room_id_for_work', { deal_id: dealId })
    .throwOnError();

  if (!roomId) {
    return [];
  }

  const questions = await threads(client, roomId);

  const { data: routes } = await client
    .from('seller_room_question_route')
    .select('question_id')
    .in(
      'question_id',
      questions.map((question) => question.id),
    )
    .throwOnError();

  const routed = new Set(routes.map((route) => route.question_id));

  const { data: newest } = await client
    .from('seller_room_question')
    .select(
      'seller_answer_check(id, question_id, message_id, status, overall, findings, follow_up, failure_reason, created_at, follow_up_sent_at, stale:seller_answer_check_is_stale)',
    )
    .eq('room_id', roomId)
    .order('created_at', {
      referencedTable: 'seller_answer_check',
      ascending: false,
    })
    .limit(1, { referencedTable: 'seller_answer_check' })
    .overrideTypes<{ seller_answer_check: CheckRow[] }[], { merge: false }>()
    .throwOnError();
  const checks = newest.flatMap((question) => question.seller_answer_check);

  const cited = new Set(
    checks.flatMap((check) =>
      (check.findings as { citations: { documentId: string }[] }[]).flatMap(
        (finding) => finding.citations.map((citation) => citation.documentId),
      ),
    ),
  );
  const { data: versions } =
    cited.size > 0
      ? await client
          .from('dr_document')
          .select('id, version')
          .in('id', [...cited])
          .throwOnError()
      : { data: [] };
  const readable = Object.fromEntries(
    versions.map((document) => [document.id, document.version]),
  );

  return questions.map((question) => {
    const latest = checks.find((check) => check.question_id === question.id);

    return {
      ...question,
      fromLenderAsk: routed.has(question.id),
      check: latest ? { ...checkAsOf(latest, Date.now()), readable } : null,
    };
  });
}
