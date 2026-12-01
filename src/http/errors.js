import multer from 'multer';
import { ZodError } from 'zod';
import { errorFields } from '../logger.js';

/** An error that is safe to show to the client. Anything else becomes a generic 500. */
export class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function fail(status, code, message, details) {
  throw new HttpError(status, code, message, details);
}

export function notFoundHandler(req, res) {
  res.status(404).json({ error: { code: 'not_found', message: 'Not found', requestId: req.id } });
}

function normalise(err) {
  if (err instanceof HttpError) return err;
  if (err instanceof ZodError) {
    const fields = err.issues.map((i) => ({ field: i.path.join('.'), message: i.message }));
    return new HttpError(400, 'validation_error', fields[0]?.message || 'Invalid request', { fields });
  }
  if (err instanceof multer.MulterError) {
    return err.code === 'LIMIT_FILE_SIZE'
      ? new HttpError(413, 'file_too_large', 'That file is larger than the upload limit')
      : new HttpError(400, 'invalid_upload', 'Upload one file in the "file" field');
  }
  if (err?.type === 'entity.too.large') return new HttpError(413, 'payload_too_large', 'Request body is too large');
  if (err?.type === 'entity.parse.failed') return new HttpError(400, 'invalid_json', 'Request body is not valid JSON');
  return null;
}

/** The single place where errors become responses: { error: { code, message, details?, requestId } }. */
export function errorHandler(logger) {
  // eslint-disable-next-line no-unused-vars -- Express identifies error handlers by their four arguments
  return (err, req, res, next) => {
    const known = normalise(err);
    if (!known) {
      (req.log || logger).error('unhandled_error', errorFields(err));
      return res.status(500).json({
        error: {
          code: 'internal_error',
          message: 'Something went wrong on our side. Please try again.',
          requestId: req.id,
        },
      });
    }
    if (known.status === 429 && known.details?.retryAfter) res.set('Retry-After', String(known.details.retryAfter));
    res.status(known.status).json({
      error: { code: known.code, message: known.message, details: known.details, requestId: req.id },
    });
  };
}
