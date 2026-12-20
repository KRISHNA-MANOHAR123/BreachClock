import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config();

const KEY_HEX_RE = /^[0-9a-fA-F]{64}$/;

export interface AppConfig {
  port: number;
  demoObjectPort: number;
  nodeEnv: 'development' | 'production' | 'test';
  demoMode: boolean;
  embedWorker: boolean;
  databaseUrl: string;
  jwtSecret: string;
  masterEncryptionKeyHex: string;
  dedupPepper: string;
  trustProxy: boolean | number;
  corsOrigins: string[];
  cloudProvider: 'local' | 'azure';
  azureStorageAccountName?: string;
  azureStorageConnectionString?: string;
  azureKeyVaultUrl?: string;
  azureServiceBusConnectionString?: string;
  azureServiceBusQueueName: string;
  azureOpenAiEndpoint?: string;
  azureOpenAiApiKey?: string;
  azureOpenAiDeployment: string;
  azureOpenAiApiVersion: string;
}

interface EphemeralDevSecrets {
  jwtSecret: string;
  masterEncryptionKeyHex: string;
  dedupPepper: string;
}

const memoryDevSecrets: EphemeralDevSecrets = {
  jwtSecret: crypto.randomBytes(36).toString('base64url'),
  masterEncryptionKeyHex: crypto.randomBytes(32).toString('hex'),
  dedupPepper: crypto.randomBytes(32).toString('base64url'),
};

function getLocalDevSecrets(databaseUrl: string, nodeEnv: string): EphemeralDevSecrets {
  if (nodeEnv === 'production') {
    return { jwtSecret: '', masterEncryptionKeyHex: '', dedupPepper: '' };
  }
  if (nodeEnv === 'test' || databaseUrl === 'memory://' || databaseUrl === 'pglite://memory') {
    return memoryDevSecrets;
  }
  const filePath = path.resolve(process.cwd(), '.pglite', '.dev-secrets.json');
  try {
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<EphemeralDevSecrets>;
      if (
        parsed.jwtSecret &&
        parsed.jwtSecret.length >= 32 &&
        parsed.masterEncryptionKeyHex &&
        KEY_HEX_RE.test(parsed.masterEncryptionKeyHex) &&
        parsed.dedupPepper &&
        parsed.dedupPepper.length >= 32
      ) {
        return parsed as EphemeralDevSecrets;
      }
    }
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(memoryDevSecrets, null, 2), { mode: 0o600 });
  } catch {
    // Fall back to in-memory random secrets if disk write is unavailable
  }
  return memoryDevSecrets;
}

function parseTrustProxy(raw: string | undefined): boolean | number {
  if (!raw || raw.trim() === '') return 1;
  if (raw === 'false' || raw === '0') return false;
  if (raw === 'true') return 1;
  const n = Number(raw);
  if (Number.isInteger(n) && n > 0 && n <= 10) return n;
  return 1;
}

function parseCorsOrigins(raw: string | undefined, port: number): string[] {
  const configured = (raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s !== '*');
  if (configured.length > 0) return configured;
  return [
    `http://localhost:${port}`,
    `http://127.0.0.1:${port}`,
    'http://localhost:5173',
    'http://127.0.0.1:5173',
  ];
}

export function loadConfig(overrides?: Partial<AppConfig>): AppConfig {
  const env = (overrides?.nodeEnv ??
    (process.env.NODE_ENV === 'production'
      ? 'production'
      : process.env.NODE_ENV === 'test'
        ? 'test'
        : 'development')) as AppConfig['nodeEnv'];

  const port = Number(overrides?.port ?? process.env.PORT ?? 3000);
  const databaseUrl =
    overrides?.databaseUrl ?? process.env.DATABASE_URL ?? 'pglite://./.pglite/breachclock';

  const devSecrets = getLocalDevSecrets(databaseUrl, env);

  // DEMO_MODE is strictly opt-in in production (defaults false when NODE_ENV=production)
  const demoMode =
    overrides?.demoMode !== undefined
      ? overrides.demoMode
      : process.env.DEMO_MODE !== undefined
        ? process.env.DEMO_MODE === 'true'
        : env !== 'production';

  return {
    port,
    demoObjectPort: Number(overrides?.demoObjectPort ?? process.env.DEMO_OBJECT_PORT ?? 4100),
    nodeEnv: env,
    demoMode,
    embedWorker:
      overrides?.embedWorker !== undefined
        ? overrides.embedWorker
        : process.env.EMBED_WORKER !== 'false',
    databaseUrl,
    jwtSecret: overrides?.jwtSecret ?? process.env.JWT_SECRET ?? devSecrets.jwtSecret,
    masterEncryptionKeyHex:
      overrides?.masterEncryptionKeyHex ??
      process.env.MASTER_ENCRYPTION_KEY_HEX ??
      devSecrets.masterEncryptionKeyHex,
    dedupPepper: overrides?.dedupPepper ?? process.env.DEDUP_PEPPER ?? devSecrets.dedupPepper,
    trustProxy: overrides?.trustProxy ?? parseTrustProxy(process.env.TRUST_PROXY),
    corsOrigins: overrides?.corsOrigins ?? parseCorsOrigins(process.env.CORS_ORIGINS, port),
    cloudProvider:
      (overrides?.cloudProvider ??
        (process.env.CLOUD_PROVIDER === 'azure' ? 'azure' : 'local')) as AppConfig['cloudProvider'],
    azureStorageAccountName: process.env.AZURE_STORAGE_ACCOUNT_NAME || undefined,
    azureStorageConnectionString: process.env.AZURE_STORAGE_CONNECTION_STRING || undefined,
    azureKeyVaultUrl: process.env.AZURE_KEYVAULT_URL || undefined,
    azureServiceBusConnectionString: process.env.AZURE_SERVICEBUS_CONNECTION_STRING || undefined,
    azureServiceBusQueueName: process.env.AZURE_SERVICEBUS_QUEUE_NAME || 'breachclock-scans',
    azureOpenAiEndpoint: process.env.AZURE_OPENAI_ENDPOINT || undefined,
    azureOpenAiApiKey: process.env.AZURE_OPENAI_API_KEY || undefined,
    azureOpenAiDeployment: process.env.AZURE_OPENAI_DEPLOYMENT || 'gpt-4o-mini',
    azureOpenAiApiVersion: process.env.AZURE_OPENAI_API_VERSION || '2024-08-01-preview',
    ...overrides,
  };
}

const KNOWN_WEAK_PREFIXES = [
  'breachclock-dev-jwt',
  'bc-dev-jwt',
  'change-me',
  'breachclock-tenant-dedup',
  'bc-dedup',
  'my_',
];

/** Refuse to boot in production with demo mode, malformed keys, or weak/default secrets. */
export function assertProductionConfig(c: AppConfig): void {
  if (c.nodeEnv !== 'production') {
    if (!KEY_HEX_RE.test(c.masterEncryptionKeyHex)) {
      throw new Error('MASTER_ENCRYPTION_KEY_HEX must be strictly 64 valid hex characters');
    }
    return;
  }
  const problems: string[] = [];
  if (c.demoMode) problems.push('DEMO_MODE must be false in production (seeds public demo logins)');
  if (!c.jwtSecret || c.jwtSecret.length < 32 || KNOWN_WEAK_PREFIXES.some((w) => c.jwtSecret.toLowerCase().startsWith(w))) {
    problems.push('JWT_SECRET must be set to a random string of at least 32 characters');
  }
  if (
    !KEY_HEX_RE.test(c.masterEncryptionKeyHex) ||
    c.masterEncryptionKeyHex === '0123456789abcdef'.repeat(4) ||
    /^0+$/.test(c.masterEncryptionKeyHex)
  ) {
    problems.push('MASTER_ENCRYPTION_KEY_HEX must be a random 64-character hex string');
  }
  if (!c.dedupPepper || c.dedupPepper.length < 32 || KNOWN_WEAK_PREFIXES.some((w) => c.dedupPepper.toLowerCase().startsWith(w))) {
    problems.push('DEDUP_PEPPER must be set to a random string of at least 32 characters');
  }
  if (problems.length > 0) {
    throw new Error(`Insecure production configuration: ${problems.join('; ')}`);
  }
}

export interface ClockProvider {
  now(): Date;
}

export class SystemClock implements ClockProvider {
  private offsetMs = 0;
  private fixedDate: Date | null = null;

  now(): Date {
    if (this.fixedDate) {
      return new Date(this.fixedDate.getTime());
    }
    return new Date(Date.now() + this.offsetMs);
  }

  setMockTime(date: Date | null): void {
    this.fixedDate = date;
  }

  advanceByMs(ms: number): void {
    if (this.fixedDate) {
      this.fixedDate = new Date(this.fixedDate.getTime() + ms);
    } else {
      this.offsetMs += ms;
    }
  }
}
