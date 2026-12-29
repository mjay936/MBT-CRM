import crypto from 'node:crypto';
import type { ApiErrorBody } from '@muse/shared';

export class AppError extends Error {
  readonly statusCode: number;
  readonly body: ApiErrorBody;

  constructor(statusCode: number, body: ApiErrorBody) {
    super(body.message);
    this.statusCode = statusCode;
    this.body = body;
  }
}

export function validationError(message: string, fieldErrors?: Record<string, string>): AppError {
  return new AppError(400, { code: 'validation_error', message, fieldErrors });
}

export function unauthenticatedError(message = 'Please sign in to continue.'): AppError {
  return new AppError(401, { code: 'unauthenticated', message });
}

export function forbiddenError(message = "You don't have access to this page."): AppError {
  // Rule 3.3 & 15.3: never reveal record names or existence
  return new AppError(403, { code: 'forbidden', message });
}

export function notFoundError(message = "You don't have access to this page."): AppError {
  // Rule 15.1 step 2: outside-scope lookups return generic refusal
  return new AppError(404, { code: 'not_found', message });
}

export function conflictError(
  changedBy: string,
  changedAt: string,
  latest: unknown,
  message: string
): AppError {
  return new AppError(409, {
    code: 'version_conflict',
    message,
    conflict: { changedBy, changedAt, latest },
  });
}

export function internalError(): AppError {
  const referenceId = crypto.randomBytes(4).toString('hex').toUpperCase();
  return new AppError(500, {
    code: 'internal_error',
    message: `Something went wrong. Nothing was changed. Try again. (Ref: ${referenceId})`,
    referenceId,
  });
}
