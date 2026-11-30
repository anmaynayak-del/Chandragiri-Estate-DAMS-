import bcrypt from 'bcryptjs';
import { createHash } from 'node:crypto';

const PREFIX = 'bcrypt-sha256$';
const passwordDigest = (password: string) => createHash('sha256').update(password, 'utf8').digest('base64');
export const validNewPassword = (password: unknown): password is string =>
  typeof password === 'string' && password.length >= 12 && password.length <= 128;
export function needsPasswordUpgrade(hash: string) {
  return !hash.startsWith(PREFIX) || bcrypt.getRounds(hash.slice(PREFIX.length)) < 12;
}

type PasswordHasherStub = {
  hashPassword(password: string): Promise<string>;
  verifyPassword(password: string, hash: string): Promise<boolean>;
  countAttempt(namespace: string, key: string, windowMs: number): Promise<{ count: number; resetAt: number }>;
};

let workerHasher: PasswordHasherStub | undefined;

// Durable Objects have a separate CPU budget from the public Worker. Local
// Node tests use bcrypt directly because they do not have a Worker binding.
export function configurePasswordHasher(stub: PasswordHasherStub | undefined) {
  workerHasher = stub;
}

export async function hashPassword(password: string): Promise<string> {
  // Versioned prehash keeps every UTF-8 byte significant beyond bcrypt's 72-byte limit.
  const digest = passwordDigest(password);
  return PREFIX + await (workerHasher ? workerHasher.hashPassword(digest) : bcrypt.hash(digest, 12));
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  const versioned = hash.startsWith(PREFIX);
  const input = versioned ? passwordDigest(password) : password;
  const stored = versioned ? hash.slice(PREFIX.length) : hash;
  return workerHasher ? workerHasher.verifyPassword(input, stored) : bcrypt.compare(input, stored);
}

export async function countSharedAttempt(namespace: string, key: string, windowMs: number) {
  return workerHasher?.countAttempt(namespace, key, windowMs);
}
