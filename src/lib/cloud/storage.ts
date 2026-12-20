import dns from 'node:dns/promises';
import http from 'node:http';
import net from 'node:net';
import { BlobServiceClient, type PublicAccessType } from '@azure/storage-blob';

export interface StorageSourceConfig {
  kind: 'azure_blob' | 'local_bucket' | 'upload_vault';
  containerOrBucket: string;
  connectionString?: string;
  accountUrl?: string;
  sasToken?: string;
}

export interface CloudObjectMeta {
  path: string;
  size: number;
  lastModified: string;
}

export interface StorageSecurityPosture {
  configPublic: boolean;
  publicAccessLevel: 'private' | 'blob' | 'container';
  encryptionAtRest: boolean;
  backupsOrVersioning: boolean;
  activityLogging: boolean;
  accessPrincipals: string[];
  sampleObjectUrl: string | null;
}

export interface CloudStorageAdapter {
  listObjects(config: StorageSourceConfig): Promise<CloudObjectMeta[]>;
  getObjectBuffer(config: StorageSourceConfig, objectPath: string): Promise<Buffer>;
  putObjectBuffer(config: StorageSourceConfig, objectPath: string, data: Buffer): Promise<void>;
  inspectSecurityPosture(config: StorageSourceConfig): Promise<StorageSecurityPosture>;
  setPublicAccessForDemo(config: StorageSourceConfig, isPublic: boolean): Promise<void>;
}

interface SimulatedBucketState {
  publicAccess: boolean;
  encryptionAtRest: boolean;
  backupsOrVersioning: boolean;
  activityLogging: boolean;
  accessPrincipals: string[];
  objects: Map<string, { buffer: Buffer; lastModified: string }>;
}

function normalizeObjectKey(rawKey: string): string {
  if (!rawKey || rawKey.includes('\0') || rawKey.includes('\\')) {
    throw new Error('Invalid object path');
  }
  const segments = rawKey.split('/').filter((s) => s.length > 0);
  if (segments.length === 0 || segments.some((s) => s === '.' || s === '..')) {
    throw new Error('Invalid object path traversal');
  }
  return segments.join('/');
}

/**
 * Local cloud-neutral object storage simulator backed by a real HTTP server.
 * When a bucket's publicAccess is false, anonymous HTTP GET returns 403 Forbidden.
 * When flipped to true ("Simulate leak"), anonymous HTTP GET returns 200 OK with Content-Length.
 */
export class LocalSimulatedObjectStorage implements CloudStorageAdapter {
  private buckets = new Map<string, SimulatedBucketState>();
  private server: http.Server | null = null;
  private boundPort: number = 0;

  ensureBucket(
    bucketName: string,
    opts?: Partial<Omit<SimulatedBucketState, 'objects'>>
  ): SimulatedBucketState {
    let bucket = this.buckets.get(bucketName);
    if (!bucket) {
      bucket = {
        publicAccess: opts?.publicAccess ?? false,
        encryptionAtRest: opts?.encryptionAtRest ?? true,
        backupsOrVersioning: opts?.backupsOrVersioning ?? true,
        activityLogging: opts?.activityLogging ?? true,
        accessPrincipals: opts?.accessPrincipals ?? [
          'priya@salon-demo.in (Owner - Read/Write)',
          'breachclock-scanner-ro (Managed Identity - ReadOnly)',
        ],
        objects: new Map(),
      };
      this.buckets.set(bucketName, bucket);
    }
    return bucket;
  }

  clearBucket(bucketName: string): void {
    this.buckets.delete(bucketName);
  }

  async startHttpServer(preferredPort: number = 0): Promise<number> {
    if (this.server && this.boundPort > 0) {
      return this.boundPort;
    }
    this.server = http.createServer((req, res) => {
      try {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        const parts = url.pathname.split('/').filter(Boolean);
        if (parts[0] !== 'buckets' || parts.length < 3) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'NotFound' }));
          return;
        }
        let bucketName: string;
        let objectKey: string;
        try {
          bucketName = decodeURIComponent(parts[1]);
          objectKey = normalizeObjectKey(parts.slice(2).map(decodeURIComponent).join('/'));
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'BadRequest' }));
          return;
        }
        const bucket = this.buckets.get(bucketName);
        if (!bucket) {
          res.writeHead(404, { 'Content-Type': 'application/xml' });
          res.end('<Error><Code>ContainerNotFound</Code></Error>');
          return;
        }
        if (!bucket.publicAccess) {
          res.writeHead(403, {
            'Content-Type': 'application/xml',
            'x-ms-error-code': 'PublicAccessNotPermitted',
          });
          res.end(
            '<Error><Code>PublicAccessNotPermitted</Code><Message>Public access is not permitted on this storage container.</Message></Error>'
          );
          return;
        }
        const obj = bucket.objects.get(objectKey);
        if (!obj) {
          res.writeHead(404, { 'Content-Type': 'application/xml' });
          res.end('<Error><Code>BlobNotFound</Code></Error>');
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(obj.buffer.byteLength),
          'Last-Modified': new Date(obj.lastModified).toUTCString(),
          'x-ms-blob-type': 'BlockBlob',
        });
        res.end(obj.buffer);
      } catch {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'InternalError' }));
      }
    });

    await new Promise<void>((resolve, reject) => {
      const onError = (err: NodeJS.ErrnoException) => {
        if (err.code === 'EADDRINUSE' && preferredPort !== 0) {
          this.server?.listen(0, '127.0.0.1');
        } else {
          reject(err);
        }
      };
      this.server!.once('error', onError);
      this.server!.listen(preferredPort, '127.0.0.1', () => {
        this.server!.off('error', onError);
        const addr = this.server!.address();
        this.boundPort = typeof addr === 'object' && addr ? addr.port : preferredPort;
        resolve();
      });
    });
    return this.boundPort;
  }

  async stopHttpServer(): Promise<void> {
    if (!this.server) return;
    const srv = this.server;
    this.server = null;
    this.boundPort = 0;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }

  getBaseUrl(): string {
    return `http://127.0.0.1:${this.boundPort}`;
  }

  async listObjects(config: StorageSourceConfig): Promise<CloudObjectMeta[]> {
    const bucket = this.ensureBucket(config.containerOrBucket);
    return Array.from(bucket.objects.entries()).map(([objectPath, v]) => ({
      path: objectPath,
      size: v.buffer.byteLength,
      lastModified: v.lastModified,
    }));
  }

  async getObjectBuffer(config: StorageSourceConfig, objectPath: string): Promise<Buffer> {
    const key = normalizeObjectKey(objectPath);
    const bucket = this.ensureBucket(config.containerOrBucket);
    const item = bucket.objects.get(key);
    if (!item) {
      throw new Error(`Object not found: ${config.containerOrBucket}/${key}`);
    }
    return item.buffer;
  }

  async putObjectBuffer(
    config: StorageSourceConfig,
    objectPath: string,
    data: Buffer
  ): Promise<void> {
    const key = normalizeObjectKey(objectPath);
    const bucket = this.ensureBucket(config.containerOrBucket);
    bucket.objects.set(key, {
      buffer: Buffer.from(data),
      lastModified: new Date().toISOString(),
    });
  }

  async inspectSecurityPosture(config: StorageSourceConfig): Promise<StorageSecurityPosture> {
    const bucket = this.ensureBucket(config.containerOrBucket);
    const firstKey = bucket.objects.keys().next().value as string | undefined;
    const sampleObjectUrl =
      firstKey && this.boundPort > 0
        ? `${this.getBaseUrl()}/buckets/${encodeURIComponent(config.containerOrBucket)}/${firstKey
            .split('/')
            .map(encodeURIComponent)
            .join('/')}`
        : null;
    return {
      configPublic: bucket.publicAccess,
      publicAccessLevel: bucket.publicAccess ? 'blob' : 'private',
      encryptionAtRest: bucket.encryptionAtRest,
      backupsOrVersioning: bucket.backupsOrVersioning,
      activityLogging: bucket.activityLogging,
      accessPrincipals: bucket.accessPrincipals,
      sampleObjectUrl,
    };
  }

  async setPublicAccessForDemo(config: StorageSourceConfig, isPublic: boolean): Promise<void> {
    const bucket = this.ensureBucket(config.containerOrBucket);
    bucket.publicAccess = isPublic;
  }
}

/** Return true if an IPv4 or IPv6 address points to private, loopback, link-local, metadata, or reserved ranges. */
export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase();
  if (ip.startsWith('::ffff:')) {
    const v4Part = ip.slice(7);
    if (net.isIPv4(v4Part)) {
      return isPrivateOrReservedIp(v4Part);
    }
    return true;
  }
  if (net.isIPv4(ip)) {
    const octets = ip.split('.').map(Number);
    if (octets.length !== 4 || octets.some((o) => Number.isNaN(o) || o < 0 || o > 255)) return true;
    const [a, b] = octets;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // link-local & cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // multicast & reserved
    return false;
  }
  if (net.isIPv6(ip)) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('fc') || ip.startsWith('fd')) return true; // ULA fc00::/7
    if (/^fe[89ab]/.test(ip)) return true; // link-local fe80::/10
    if (ip.startsWith('ff')) return true; // multicast
    return false;
  }
  return true;
}

/**
 * Validates an external URL against SSRF rules: scheme check, no embedded credentials,
 * optional hostname allowlist, and DNS resolution check blocking private/loopback/metadata IPs.
 */
export async function assertSafeExternalUrl(
  rawUrl: string,
  options?: {
    allowedLocalOrigin?: string | null;
    allowedHostSuffixes?: string[];
  }
): Promise<URL> {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    throw new Error('Invalid external URL');
  }
  if (u.username || u.password) {
    throw new Error('URLs with embedded credentials are not allowed');
  }
  if (options?.allowedLocalOrigin && u.origin === options.allowedLocalOrigin) {
    return u;
  }
  if (u.protocol !== 'https:') {
    throw new Error('Only HTTPS external endpoints are allowed');
  }
  const hostname = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!hostname || hostname === 'localhost' || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    throw new Error('Local or internal hostnames are not allowed');
  }
  if (options?.allowedHostSuffixes && options.allowedHostSuffixes.length > 0) {
    const allowed = options.allowedHostSuffixes.some(
      (suffix) => hostname.endsWith(suffix.toLowerCase())
    );
    if (!allowed) {
      throw new Error(`External hostname '${hostname}' is not in the trusted allowlist`);
    }
  }
  if (net.isIP(hostname)) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new Error('Private, loopback, or metadata IP addresses are not allowed');
    }
    return u;
  }
  const resolved = await dns.lookup(hostname, { all: true, verbatim: true });
  if (resolved.length === 0) {
    throw new Error('DNS resolution returned no addresses');
  }
  for (const record of resolved) {
    if (isPrivateOrReservedIp(record.address)) {
      throw new Error('Resolved destination IP is private, loopback, or reserved');
    }
  }
  return u;
}

const AZURE_BLOB_HOST_RE = /^[a-z0-9]{3,24}\.blob\.core\.windows\.net$/i;
const SAFE_CONTAINER_RE = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/i;
const FORBIDDEN_CONN_KEYS = new Set([
  'blobendpoint',
  'queueendpoint',
  'tableendpoint',
  'fileendpoint',
  'sharedaccesssignature',
  'blobsecondaryendpoint',
]);

/** Reject user-supplied endpoints, connection-string overrides, or invalid container names (SSRF). */
export function assertSafeAzureConfig(c: {
  connectionString?: string;
  accountUrl?: string;
  containerOrBucket?: string;
}): void {
  const bad = (m: string) => new Error(`Invalid Azure config: ${m}`);
  if (c.containerOrBucket && !SAFE_CONTAINER_RE.test(c.containerOrBucket)) {
    throw bad('containerOrBucket must be 3-63 alphanumeric/hyphen characters without path separators');
  }
  if (c.accountUrl) {
    let u: URL;
    try {
      u = new URL(c.accountUrl);
    } catch {
      throw bad('accountUrl must be a valid HTTPS URL');
    }
    if (
      u.protocol !== 'https:' ||
      u.port ||
      u.username ||
      u.password ||
      u.search ||
      u.hash ||
      !AZURE_BLOB_HOST_RE.test(u.hostname)
    ) {
      throw bad('accountUrl must be https://<account>.blob.core.windows.net without port, credentials, or query');
    }
  }
  if (c.connectionString) {
    const parts = c.connectionString
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    const seen = new Set<string>();
    for (const part of parts) {
      const eq = part.indexOf('=');
      if (eq <= 0) throw bad('malformed connection string segment');
      const key = part.slice(0, eq).trim().toLowerCase();
      const val = part.slice(eq + 1).trim();
      if (seen.has(key)) throw bad(`duplicate key '${key}' in connection string`);
      seen.add(key);
      if (FORBIDDEN_CONN_KEYS.has(key)) {
        throw bad(`custom endpoint override '${key}' is not allowed in connection strings`);
      }
      if (key === 'defaultendpointsprotocol' && val.toLowerCase() !== 'https') {
        throw bad('DefaultEndpointsProtocol must be https');
      }
      if (key === 'endpointsuffix' && val.toLowerCase() !== 'core.windows.net') {
        throw bad('EndpointSuffix must be core.windows.net');
      }
      if (key === 'accountname' && !/^[a-z0-9]{3,24}$/i.test(val)) {
        throw bad('AccountName must be 3-24 lowercase letters or digits');
      }
    }
    if (!seen.has('accountname')) {
      throw bad('connectionString must specify AccountName');
    }
  }
  if (!c.accountUrl && !c.connectionString) {
    throw bad('connectionString or accountUrl required');
  }
}

/**
 * Real Azure Blob Storage Adapter using @azure/storage-blob.
 */
export class AzureBlobStorageAdapter implements CloudStorageAdapter {
  private getClient(config: StorageSourceConfig): BlobServiceClient {
    assertSafeAzureConfig(config);
    if (config.connectionString) {
      return BlobServiceClient.fromConnectionString(config.connectionString);
    }
    if (config.accountUrl) {
      const url = config.sasToken
        ? `${config.accountUrl.replace(/\/$/, '')}?${config.sasToken.replace(/^\?/, '')}`
        : config.accountUrl;
      return new BlobServiceClient(url);
    }
    throw new Error('Azure Blob Storage requires connectionString or accountUrl');
  }

  async listObjects(config: StorageSourceConfig): Promise<CloudObjectMeta[]> {
    const client = this.getClient(config);
    const container = client.getContainerClient(config.containerOrBucket);
    const items: CloudObjectMeta[] = [];
    for await (const blob of container.listBlobsFlat()) {
      items.push({
        path: blob.name,
        size: blob.properties.contentLength ?? 0,
        lastModified: (blob.properties.lastModified ?? new Date()).toISOString(),
      });
    }
    return items;
  }

  async getObjectBuffer(config: StorageSourceConfig, objectPath: string): Promise<Buffer> {
    const client = this.getClient(config);
    const blob = client.getContainerClient(config.containerOrBucket).getBlobClient(objectPath);
    return await blob.downloadToBuffer();
  }

  async putObjectBuffer(
    config: StorageSourceConfig,
    objectPath: string,
    data: Buffer
  ): Promise<void> {
    const client = this.getClient(config);
    const container = client.getContainerClient(config.containerOrBucket);
    await container.createIfNotExists();
    const blockBlob = container.getBlockBlobClient(objectPath);
    await blockBlob.uploadData(data);
  }

  async inspectSecurityPosture(config: StorageSourceConfig): Promise<StorageSecurityPosture> {
    const client = this.getClient(config);
    const container = client.getContainerClient(config.containerOrBucket);
    const props = await container.getProperties();
    const publicLevel = props.blobPublicAccess;
    let activityLogging = false;
    try {
      const serviceProps = await client.getProperties();
      activityLogging = Boolean(
        serviceProps.blobAnalyticsLogging?.read || serviceProps.blobAnalyticsLogging?.write
      );
    } catch {
      activityLogging = false;
    }
    let sampleObjectUrl: string | null = null;
    for await (const blob of container.listBlobsFlat()) {
      const rawBlobUrl = container.getBlobClient(blob.name).url;
      const parsed = new URL(rawBlobUrl);
      parsed.search = '';
      sampleObjectUrl = parsed.toString();
      break;
    }
    return {
      configPublic: publicLevel === 'blob' || publicLevel === 'container',
      publicAccessLevel:
        publicLevel === 'container' ? 'container' : publicLevel === 'blob' ? 'blob' : 'private',
      encryptionAtRest: true, // Azure Storage SSE is enforced at rest
      backupsOrVersioning: Boolean(props.isImmutableStorageWithVersioningEnabled),
      activityLogging,
      accessPrincipals: ['Azure RBAC / SharedKey / Read-Only Scanner SAS'],
      sampleObjectUrl,
    };
  }

  async setPublicAccessForDemo(config: StorageSourceConfig, isPublic: boolean): Promise<void> {
    const client = this.getClient(config);
    const container = client.getContainerClient(config.containerOrBucket);
    const access: PublicAccessType | undefined = isPublic ? 'blob' : undefined;
    await container.setAccessPolicy(access);
  }
}
