/** The two things Claude can propose, what they become in Procore, and how we check what was saved. */
import { z } from 'zod';
import type { Row } from '../procore/api';

export const isRealDate = (value: string) => {
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

export const DateInput = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
  .refine(isRealDate, 'That date does not exist');

export const IdInput = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

// Invisible characters can hide text from the person approving. Procore keeps RFI questions
// as formatted text, so anything that could be read as HTML is refused rather than altered.
const plain = (max: number, hidden: RegExp) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((s) => !hidden.test(s), 'Use plain text without hidden characters')
    .refine((s) => !/<[a-z/!?]|&#?\w+;/i.test(s), 'Use plain text without HTML');
const oneLine = (max: number) => plain(max, /[\p{Cc}\p{Cf}]/u);
const paragraphs = (max: number) => plain(max, /[^\P{Cc}\n]|\p{Cf}/u);

export const RfiInput = z.strictObject({
  project_id: IdInput.describe('Procore project id, from list_projects'),
  subject: oneLine(200).describe('Short subject line'),
  question: paragraphs(5000).describe('The question, as plain text'),
  rfi_manager_id: IdInput.describe('The person who will manage this RFI, from list_rfi_managers. Procore requires one'),
  drawing_number: oneLine(100).optional().describe('Drawing the question is about'),
});

export const NoteInput = z.strictObject({
  project_id: IdInput.describe('Procore project id, from list_projects'),
  date: DateInput.describe('Day of the daily log, YYYY-MM-DD'),
  comment: paragraphs(3000).describe('The note, as plain text'),
  is_issue: z.boolean().default(false).describe('Flag the note as an issue that affects the project'),
});

export type Draft =
  | { kind: 'rfi'; projectId: number; subject: string; question: string; managerId: number; drawingNumber: string | null }
  | { kind: 'note'; projectId: number; date: string; comment: string; isIssue: boolean };

export const rfiFrom = (input: z.infer<typeof RfiInput>): Draft => ({
  kind: 'rfi',
  projectId: input.project_id,
  subject: input.subject,
  question: input.question,
  managerId: input.rfi_manager_id,
  drawingNumber: input.drawing_number ?? null,
});

export const noteFrom = (input: z.infer<typeof NoteInput>): Draft => ({
  kind: 'note',
  projectId: input.project_id,
  date: input.date,
  comment: input.comment,
  isIssue: input.is_issue,
});

/** Compare text by its words: Procore may change line breaks and spaces when it saves. */
export const sameText = (a: unknown, b: unknown) => words(a) === words(b);
const words = (value: unknown) => String(value ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
/** For spotting look-alikes: also ignore capitals and punctuation. */
export const looksLike = (a: unknown, b: unknown) => letters(a) === letters(b);
const letters = (value: unknown) => words(value).toLowerCase().replace(/[^\p{L}\p{N} ]/gu, '').replace(/ +/g, ' ').trim();

/** The proposal number goes into the note itself, because a note has no field for it. */
export const noteText = (comment: string, proposalId: string) => `${comment} [${proposalId}]`;
export const withoutNumber = (comment: unknown) => String(comment ?? '').replace(/ \[PCP-[0-9A-F]{10}\]$/, '');

/** Is the record Procore saved the one that was approved? */
export function matchesDraft(saved: Row, draft: Draft, proposalId: string): boolean {
  if (draft.kind === 'rfi') {
    return (
      saved.status === 'draft' &&
      sameText(saved.subject, draft.subject) &&
      saved.questions?.length === 1 &&
      sameText(saved.questions[0].plain_text_body, draft.question) &&
      saved.rfi_manager?.id === draft.managerId &&
      sameText(saved.reference, proposalId) &&
      sameText(saved.drawing_number, draft.drawingNumber)
    );
  }
  return (
    saved.date === draft.date &&
    sameText(saved.comment, noteText(draft.comment, proposalId)) &&
    (saved.is_issue_day === true) === draft.isIssue
  );
}
