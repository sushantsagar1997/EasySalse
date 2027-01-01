import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { badRequest } from './lib/errors.js';

const scrypt = promisify(crypto.scrypt);
const COST = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const MIN_LENGTH = { owner: 10, manager: 10, cashier: 6 };

export function checkPasswordRules(password, role) {
  if (typeof password !== 'string') throw badRequest('Password is required.');
  if (password.length < MIN_LENGTH[role]) {
    throw badRequest(`Password must be at least ${MIN_LENGTH[role]} characters for a ${role}.`);
  }
  if (password.length > 200) throw badRequest('Password must be at most 200 characters.');
  if (/^(.)\1*$/.test(password) || '01234567890123456789'.includes(password)) {
    throw badRequest('That password is too easy to guess.');
  }
}

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, 32, COST);
  return `${salt.toString('base64')}:${key.toString('base64')}`;
}

// Checked when the username does not exist, so that both cases take the same time.
const DUMMY_HASH = await hashPassword(crypto.randomUUID());

export async function verifyPassword(password, stored) {
  const [salt, key] = (stored ?? DUMMY_HASH).split(':').map((part) => Buffer.from(part, 'base64'));
  const actual = await scrypt(String(password), salt, 32, COST);
  return crypto.timingSafeEqual(actual, key) && stored !== undefined;
}
