import { parse } from 'pg-connection-string';
import type { ClientConfig } from 'pg';

/**
 * Session GUCs Neon does not honour as dedicated startup parameters, but does
 * honour when passed through the `options` startup parameter as `-c name=value`.
 * @see https://github.com/neondatabase/serverless/issues/245
 */
const TIMEOUT_KEYS = [
  'statement_timeout',
  'lock_timeout',
  'idle_in_transaction_session_timeout',
] as const;

function alreadyInOptions(options: string, key: string): boolean {
  return new RegExp(`(?:-c\\s+)?${key}\\s*=`).test(options);
}

/**
 * Encode numeric session-timeout Client/Pool options into `options` (`-c …`)
 * so Neon WebSocket (and plain TCP) proxies apply them. Leaves the original
 * timeout fields in place for pg's own startup message.
 */
export function withNeonSessionTimeouts(config: ClientConfig): ClientConfig {
  const fromString = config.connectionString
    ? (parse(config.connectionString) as ClientConfig)
    : undefined;
  const merged: ClientConfig = fromString
    ? { ...config, ...fromString }
    : config;

  const existingOptions =
    typeof merged.options === 'string' ? merged.options : '';
  const parts: string[] = [];
  if (existingOptions) parts.push(existingOptions);

  for (const key of TIMEOUT_KEYS) {
    const value = merged[key as keyof ClientConfig];
    if (value === undefined || value === false || value === null) continue;
    const ms = parseInt(String(value), 10);
    if (Number.isNaN(ms)) continue;
    if (alreadyInOptions(existingOptions, key)) continue;
    parts.push(`-c ${key}=${ms}`);
  }

  if (parts.length === (existingOptions ? 1 : 0)) return config;
  return { ...config, options: parts.join(' ') };
}
