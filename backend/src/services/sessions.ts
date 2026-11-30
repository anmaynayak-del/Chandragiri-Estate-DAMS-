import { runtimeBinding, runtimeValue } from '../config/runtime';

export const SESSION_SECONDS = 7 * 24 * 60 * 60;

export function sessionRelease(): string {
  const metadata = runtimeBinding('CF_VERSION_METADATA') as { id?: unknown } | undefined;
  if (metadata && typeof metadata.id === 'string' && metadata.id) return metadata.id;
  return runtimeValue('AUTH_RELEASE') || 'local-development';
}
