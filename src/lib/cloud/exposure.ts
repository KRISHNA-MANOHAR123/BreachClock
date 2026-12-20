import {
  assertSafeExternalUrl,
  type CloudStorageAdapter,
  type StorageSecurityPosture,
  type StorageSourceConfig,
} from './storage.ts';

export interface AnonymousFetchProof {
  attempted: boolean;
  sampleUrl: string | null;
  statusCode: number | null;
  contentLength: number | null;
  checkedAt: string;
  reachableAnonymously: boolean;
  blockedReason?: string;
  bodyTruncated?: boolean;
}

export interface ExposureCheckOutcome {
  posture: StorageSecurityPosture;
  proof: AnonymousFetchProof;
  isExposed: boolean;
}

const MAX_DRAINED_BYTES = 1 * 1024 * 1024; // 1 MB cap prevents memory/bandwidth exhaustion

/**
 * Performs an unauthenticated HTTP GET to a sample object URL with ZERO credentials.
 * Validates the target URL against SSRF rules (allowing only the local demo simulator origin when provided).
 * Counts bytes / reads Content-Length and immediately discards stream chunks up to MAX_DRAINED_BYTES.
 */
export async function performAnonymousFetchProof(
  sampleUrl: string | null,
  options?: { allowedLocalOrigin?: string | null; allowedHostSuffixes?: string[] }
): Promise<AnonymousFetchProof> {
  const checkedAt = new Date().toISOString();
  if (!sampleUrl) {
    return {
      attempted: false,
      sampleUrl: null,
      statusCode: null,
      contentLength: null,
      checkedAt,
      reachableAnonymously: false,
    };
  }
  try {
    await assertSafeExternalUrl(sampleUrl, {
      allowedLocalOrigin: options?.allowedLocalOrigin,
      allowedHostSuffixes: options?.allowedHostSuffixes,
    });
  } catch (err) {
    return {
      attempted: false,
      sampleUrl,
      statusCode: null,
      contentLength: null,
      checkedAt,
      reachableAnonymously: false,
      blockedReason: err instanceof Error ? err.message : 'Blocked by SSRF policy',
    };
  }

  try {
    const res = await fetch(sampleUrl, {
      method: 'GET',
      headers: {
        'Cache-Control': 'no-cache',
        'User-Agent': 'BreachClock-AnonymousExposureVerifier/1.0',
      },
      redirect: 'manual',
      signal: AbortSignal.timeout(8000),
    });
    const headerLen = res.headers.get('content-length');
    const parsedHeaderLen = headerLen !== null && /^\d+$/.test(headerLen.trim()) ? Number(headerLen) : null;
    let byteCount = parsedHeaderLen ?? 0;
    let bodyTruncated = false;

    if (res.body) {
      const reader = res.body.getReader();
      let measured = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            measured += value.byteLength;
            if (measured >= MAX_DRAINED_BYTES) {
              bodyTruncated = true;
              await reader.cancel();
              break;
            }
          }
        }
      } finally {
        reader.releaseLock();
      }
      if (parsedHeaderLen === null) {
        byteCount = measured;
      }
    }

    return {
      attempted: true,
      sampleUrl,
      statusCode: res.status,
      contentLength: byteCount,
      checkedAt,
      reachableAnonymously: res.status === 200,
      ...(bodyTruncated ? { bodyTruncated: true } : {}),
    };
  } catch {
    return {
      attempted: true,
      sampleUrl,
      statusCode: 0,
      contentLength: null,
      checkedAt,
      reachableAnonymously: false,
    };
  }
}

export async function runSourceExposureCheck(
  adapter: CloudStorageAdapter,
  config: StorageSourceConfig,
  options?: { allowedLocalOrigin?: string | null; allowedHostSuffixes?: string[] }
): Promise<ExposureCheckOutcome> {
  const posture = await adapter.inspectSecurityPosture(config);
  const proof = await performAnonymousFetchProof(posture.sampleObjectUrl, options);
  return {
    posture,
    proof,
    isExposed: posture.configPublic || proof.reachableAnonymously,
  };
}
