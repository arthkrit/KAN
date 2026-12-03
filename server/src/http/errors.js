export class AppError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
  }
}

function body(code, message) {
  return { error: { code, message } };
}

export function errorHandler(err, req, reply) {
  if (err instanceof AppError) {
    return reply.status(err.status).send(body(err.code, err.message));
  }
  if (err.validation) {
    return reply.status(400).send(body('invalid_request', err.message));
  }
  if ((err instanceof SyntaxError || (typeof err.code === 'string' && err.code.startsWith('FST_'))) && err.statusCode >= 400 && err.statusCode < 500) {
    // Fastify-level client errors (malformed JSON, unsupported media type, ...).
    return reply.status(err.statusCode).send(body('invalid_request', err.message));
  }
  req.log.error({ err }, 'unhandled error');
  return reply.status(500).send(body('internal_error', 'Internal server error'));
}

export function notFoundHandler(req, reply) {
  return reply.status(404).send(body('not_found', 'Route not found'));
}
