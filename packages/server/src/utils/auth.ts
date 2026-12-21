import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { eq } from 'drizzle-orm';
import { config } from '../config.js';
import { getDb, schema } from '../db/index.js';
import type { FastifyRequest, FastifyReply } from 'fastify';
import type { ErrorCode } from '@backspace/shared/src/errors';

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, config.passwordHashCost);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

export interface JwtPayload {
  userId: string;
  username: string;
  iat?: number;
  /** Millisecond-precision issuance timestamp used to avoid 1-second revocation races. */
  iatMs?: number;
}

export function signJwt(
  payload: JwtPayload,
  options?: { expiresIn?: jwt.SignOptions['expiresIn'] },
): string {
  const enriched: JwtPayload = payload.iat !== undefined
    ? payload
    : { ...payload, iatMs: payload.iatMs ?? Date.now() };
  const signOptions: jwt.SignOptions = {
    expiresIn: options?.expiresIn ?? (config.jwtExpiresIn as unknown as jwt.SignOptions['expiresIn']),
  };
  return jwt.sign(enriched, config.jwtSecret, signOptions);
}

/**
 * True when a token was issued before the account's last password change/reset.
 * Prefers millisecond-precision `iatMs` (eliminates same-second races where
 * `iat === Math.floor(passwordChangedAt / 1000)`), and falls back cleanly for
 * legacy tokens carrying only second-precision `iat`.
 */
export function isTokenRevokedByPasswordChange(
  payload: Pick<JwtPayload, 'iat' | 'iatMs'>,
  passwordChangedAt: number | null | undefined,
): boolean {
  if (!passwordChangedAt) return false;
  if (typeof payload.iatMs === 'number' && Number.isFinite(payload.iatMs)) {
    return payload.iatMs < passwordChangedAt;
  }
  if (typeof payload.iat === 'number') {
    return payload.iat * 1000 <= passwordChangedAt;
  }
  return false;
}

export function verifyJwt(token: string): JwtPayload {
  const decoded = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] }) as JwtPayload;
  return decoded;
}

/**
 * AuthError carries an HTTP status code so raw-IncomingMessage paths
 * (e.g. tus hooks) can re-throw with a status the caller maps onto
 * its own response object.
 */
export class AuthError extends Error {
  statusCode: number;
  /** Stable code for the client; the message stays the English log text. */
  code: ErrorCode;
  constructor(message: string, statusCode: number, code: ErrorCode = 'unauthorized') {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

/**
 * Verify a JWT token AND confirm the user still exists, isn't deleted,
 * and the token hasn't been revoked by a password change. Returns the
 * resolved user identity. Throws AuthError (statusCode = 401) on any
 * failure.
 *
 * Used by Fastify's `authenticate` preHandler AND by raw-IncomingMessage
 * paths (tus hooks) that can't go through the preHandler pipeline.
 */
export async function verifyJwtAndUser(token: string): Promise<{
  userId: string;
  username: string;
  homeInstance: string | null;
  iatMs?: number;
}> {
  let payload: JwtPayload;
  try {
    payload = verifyJwt(token);
  } catch {
    throw new AuthError('Invalid or expired token', 401);
  }

  const db = getDb();
  const user = db.select({
    id: schema.users.id,
    isDeleted: schema.users.isDeleted,
    passwordChangedAt: schema.users.passwordChangedAt,
    homeInstance: schema.users.homeInstance,
  }).from(schema.users).where(eq(schema.users.id, payload.userId)).get();

  if (!user || user.isDeleted === 1) {
    throw new AuthError('This account has been deleted', 401, 'account_deleted');
  }

  // Reject tokens issued before the last password change (token revocation).
  if (isTokenRevokedByPasswordChange(payload, user.passwordChangedAt)) {
    throw new AuthError('Token has been revoked — please log in again', 401);
  }

  return {
    userId: payload.userId,
    username: payload.username,
    homeInstance: user.homeInstance ?? null,
    iatMs: payload.iatMs,
  };
}

export async function authenticate(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  const authHeader = request.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return reply.code(401).send({ error: 'Missing or invalid authorization header', code: 'unauthorized', statusCode: 401 });
  }

  const token = authHeader.slice(7);
  try {
    const identity = await verifyJwtAndUser(token);
    (request as FastifyRequest & { userId: string; username: string }).userId = identity.userId;
    (request as FastifyRequest & { userId: string; username: string }).username = identity.username;
    (request as FastifyRequest & { userId: string; username: string }).homeInstance = identity.homeInstance;
    request.tokenIatMs = identity.iatMs;
  } catch (err) {
    if (err instanceof AuthError) {
      return reply.code(err.statusCode).send({ error: err.message, code: err.code, statusCode: err.statusCode });
    }
    return reply.code(401).send({ error: 'Invalid or expired token', code: 'unauthorized', statusCode: 401 });
  }
}

export async function requireAdmin(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  const db = getDb();
  const caller = db.select().from(schema.users).where(eq(schema.users.id, request.userId)).get();
  if (!caller || caller.isAdmin !== 1) {
    return reply.code(403).send({ error: 'Only instance admins can perform this action', code: 'forbidden', statusCode: 403 });
  }
}

export async function requireLocalUser(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  if (request.homeInstance) {
    return reply.code(403).send({
      error: 'Federated users must use their home instance for DM operations',
      code: 'forbidden',
      statusCode: 403,
    });
  }
}

declare module 'fastify' {
  interface FastifyRequest {
    userId: string;
    username: string;
    homeInstance: string | null;
    tokenIatMs?: number;
  }
}
