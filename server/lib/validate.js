import { badRequest } from './errors.js';

export function text(value, label, { max = 200, min = 1, optional = false } = {}) {
  if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) {
    if (optional) return null;
    throw badRequest(`${label} is required.`);
  }
  if (typeof value !== 'string') throw badRequest(`${label} must be text.`);
  const trimmed = value.trim();
  if (trimmed.length < min) throw badRequest(`${label} must be at least ${min} characters.`);
  if (trimmed.length > max) throw badRequest(`${label} must be at most ${max} characters.`);
  return trimmed;
}

export function integer(value, label, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (!Number.isSafeInteger(value)) throw badRequest(`${label} must be a whole number.`);
  if (value < min || value > max) throw badRequest(`${label} must be between ${min} and ${max}.`);
  return value;
}

export function oneOf(value, label, allowed) {
  if (!allowed.includes(value)) throw badRequest(`${label} must be one of: ${allowed.join(', ')}.`);
  return value;
}

export function boolean(value, label) {
  if (typeof value !== 'boolean') throw badRequest(`${label} must be yes or no.`);
  return value;
}

/** A calendar date written as YYYY-MM-DD. */
export function date(value, label) {
  const ok = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
  const parsed = ok ? new Date(`${value}T00:00:00Z`) : null;
  if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw badRequest(`${label} must be a real date.`);
  }
  return value;
}
