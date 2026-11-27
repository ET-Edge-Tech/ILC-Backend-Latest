import { isProd } from './env.js';
import { notFound } from './errors.js';

// For testing helpers that must not exist in production: the route answers "not found" there.
export const devOnly =
  (prod = isProd) =>
  (_req, _res, next) =>
    prod ? next(notFound('Route not found')) : next();
