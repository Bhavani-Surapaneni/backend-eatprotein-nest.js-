import type { NextFunction, Request, Response } from 'express';

/**
 * The CORS headers BaseController::initController() set on every response,
 * and its early exit for preflight requests (empty 200 body).
 */
export function corsMiddleware(req: Request, res: Response, next: NextFunction): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  // Browsers never let "*" cover Authorization, so it is named (nutrition admin routes send a Bearer token).
  res.setHeader('Access-Control-Allow-Headers', '*, Authorization');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS, PUT, PATCH, DELETE');
  if (req.method === 'OPTIONS') {
    res.status(200).setHeader('Content-Type', 'application/json');
    res.end();
    return;
  }
  next();
}
