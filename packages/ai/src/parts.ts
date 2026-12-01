import { z } from 'zod';

const documentPart = z.object({
  id: z.int(),
  kind: z.literal('document'),
  v: z.literal(1),
  documentId: z.guid().toLowerCase(),
  documentName: z.string(),
  version: z.int(),
  page: z.int().optional(),
  sheet: z.string().optional(),
  note: z.string().optional(),
});

export const answerPart = z.discriminatedUnion('kind', [documentPart]);

export type AnswerPart = z.infer<typeof answerPart>;
