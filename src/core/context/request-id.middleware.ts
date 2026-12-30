import type { NextFunction, Request, Response } from 'express';
import { newId } from '../../common/utils/id.util';

const SAFE_ID = /^[A-Za-z0-9._-]{8,64}$/;

/**
 * Assigns `req.id` once (reusing a well-formed `X-Request-Id` from the load balancer) so the
 * logger, CLS context, audit rows and error bodies all share the same id.
 */
export function requestIdMiddleware(req: Request, res: Response, next: NextFunction): void {
  const incoming = req.headers['x-request-id'];
  const id = typeof incoming === 'string' && SAFE_ID.test(incoming) ? incoming : newId();
  (req as Request & { id: string }).id = id;
  res.setHeader('X-Request-Id', id);
  next();
}
