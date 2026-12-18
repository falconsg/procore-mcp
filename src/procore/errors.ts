/**
 * An error whose message is safe to show to a person or to Claude.
 *
 * For writes, `definite` matters: true means Procore certainly did not create
 * anything (nothing was sent, or it answered with a refusal). When it is not
 * true, the record may exist and a person has to check.
 */
export class ProcoreError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly definite = false,
  ) {
    super(message);
    this.name = 'ProcoreError';
  }
}

export const badInput = (message: string) => new ProcoreError('bad_input', message, true);
