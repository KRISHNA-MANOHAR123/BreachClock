import {
  decryptEnvelopeAesGcm,
  encryptEnvelopeAesGcm,
  type SecretsManager,
} from '../src/lib/cloud/index.ts';
import type { DatabaseAdapter } from './db.ts';

/**
 * Database-backed Secrets Manager using AES-256-GCM versioned envelope encryption
 * with row-bound Additional Authenticated Data (AAD = tenant_id + config_ref).
 */
export class DbEnvelopeSecretsManager implements SecretsManager {
  private db: DatabaseAdapter;
  private masterKeyHex: string;

  constructor(db: DatabaseAdapter, masterKeyHex: string) {
    this.db = db;
    this.masterKeyHex = masterKeyHex;
  }

  private buildAad(tenantId: string, configRef: string): string {
    return `tenant:${tenantId}|config_ref:${configRef}`;
  }

  async putSecret(tenantId: string, configRef: string, secretJson: string): Promise<void> {
    const env = encryptEnvelopeAesGcm(secretJson, this.masterKeyHex, this.buildAad(tenantId, configRef));
    await this.db.query(
      `INSERT INTO secrets_vault (tenant_id, config_ref, version, iv_hex, auth_tag_hex, ciphertext_hex)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (tenant_id, config_ref)
       DO UPDATE SET version = EXCLUDED.version,
                     iv_hex = EXCLUDED.iv_hex,
                     auth_tag_hex = EXCLUDED.auth_tag_hex,
                     ciphertext_hex = EXCLUDED.ciphertext_hex`,
      [tenantId, configRef, env.version, env.ivHex, env.authTagHex, env.ciphertextHex]
    );
  }

  async getSecret(tenantId: string, configRef: string): Promise<string | null> {
    const res = await this.db.query<{
      version: 'v1';
      iv_hex: string;
      auth_tag_hex: string;
      ciphertext_hex: string;
    }>(
      `SELECT version, iv_hex, auth_tag_hex, ciphertext_hex
       FROM secrets_vault
       WHERE tenant_id = $1 AND config_ref = $2`,
      [tenantId, configRef]
    );
    if (res.rows.length === 0) {
      return null;
    }
    const row = res.rows[0];
    return decryptEnvelopeAesGcm(
      {
        version: row.version,
        ivHex: row.iv_hex,
        authTagHex: row.auth_tag_hex,
        ciphertextHex: row.ciphertext_hex,
      },
      this.masterKeyHex,
      this.buildAad(tenantId, configRef)
    );
  }
}
