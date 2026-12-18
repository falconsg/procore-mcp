/**
 * Who may use this server. Fails closed: with both lists empty, nobody gets in.
 * Both lists are checked again on every request, so removing someone works at once.
 */
export interface AccessLists {
  ALLOWED_EMAILS?: string;
  APPROVER_EMAILS?: string;
}

const onList = (email: string, list: string | undefined): boolean =>
  (list ?? '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean)
    .includes(email.toLowerCase());

/** May connect Claude, to read and propose. */
export const mayUseClaude = (email: string, lists: AccessLists) => onList(email, lists.ALLOWED_EMAILS);

/** May approve and reject proposals. */
export const mayApprove = (email: string, lists: AccessLists) => onList(email, lists.APPROVER_EMAILS);
