import type { ApiKeyView, WebhookFormat, WebhookView } from '@faro/core';
import { createHash, randomBytes } from 'node:crypto';
import type { Queryable } from './pool';

// ------------------------------------------------------------------ API keys

/**
 * SHA-256 is the right tool here: the key is 192 random bits, so there is nothing to brute-force.
 * (bcrypt/argon2 exist to slow down guessing of human-chosen passwords.)
 */
export function hashApiKey(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

export function generateApiKey(): string {
  return `faro_${randomBytes(24).toString('base64url')}`;
}

function toApiKeyView(row: Record<string, any>): ApiKeyView {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    createdAt: row.created_at.toISOString(),
    lastUsedAt: row.last_used_at ? row.last_used_at.toISOString() : null,
    revokedAt: row.revoked_at ? row.revoked_at.toISOString() : null,
  };
}

/** Returns the plaintext key exactly once. Only its hash is stored. */
export async function createApiKey(db: Queryable, name: string): Promise<{ key: string; view: ApiKeyView }> {
  const key = generateApiKey();
  const { rows } = await db.query(
    `INSERT INTO api_keys (name, prefix, key_hash) VALUES ($1, $2, $3) RETURNING *`,
    [name, key.slice(0, 11), hashApiKey(key)],
  );
  return { key, view: toApiKeyView(rows[0]) };
}

/** Idempotent: used to seed the demo key from an environment variable. */
export async function ensureApiKey(db: Queryable, name: string, key: string): Promise<void> {
  await db.query(
    `INSERT INTO api_keys (name, prefix, key_hash) VALUES ($1, $2, $3) ON CONFLICT (key_hash) DO NOTHING`,
    [name, key.slice(0, 11), hashApiKey(key)],
  );
}

export async function verifyApiKey(db: Queryable, key: string): Promise<{ id: string; name: string } | null> {
  const { rows } = await db.query(`SELECT id, name FROM api_keys WHERE key_hash = $1 AND revoked_at IS NULL`, [
    hashApiKey(key),
  ]);
  const found = rows[0];
  if (!found) return null;
  // Touch last_used_at at most once a minute so reads do not turn into writes.
  await db.query(
    `UPDATE api_keys SET last_used_at = now()
      WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute')`,
    [found.id],
  );
  return { id: found.id, name: found.name };
}

export async function listApiKeys(db: Queryable): Promise<ApiKeyView[]> {
  const { rows } = await db.query('SELECT * FROM api_keys ORDER BY created_at DESC');
  return rows.map(toApiKeyView);
}

export async function revokeApiKey(db: Queryable, id: string): Promise<boolean> {
  const { rows } = await db.query(
    `UPDATE api_keys SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL RETURNING id`,
    [id],
  );
  return rows.length > 0;
}

// ------------------------------------------------------------------ webhook endpoints

function toWebhookView(row: Record<string, any>): WebhookView {
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    format: row.format as WebhookFormat,
    enabled: row.enabled,
    createdAt: row.created_at.toISOString(),
  };
}

export async function createWebhook(
  db: Queryable,
  input: { name: string; url: string; format: WebhookFormat },
): Promise<WebhookView> {
  const { rows } = await db.query(
    `INSERT INTO webhook_endpoints (name, url, format) VALUES ($1, $2, $3) RETURNING *`,
    [input.name, input.url, input.format],
  );
  return toWebhookView(rows[0]);
}

export async function listWebhooks(db: Queryable): Promise<WebhookView[]> {
  const { rows } = await db.query('SELECT * FROM webhook_endpoints ORDER BY created_at DESC');
  return rows.map(toWebhookView);
}

export async function deleteWebhook(db: Queryable, id: string): Promise<boolean> {
  const { rows } = await db.query('DELETE FROM webhook_endpoints WHERE id = $1 RETURNING id', [id]);
  return rows.length > 0;
}
