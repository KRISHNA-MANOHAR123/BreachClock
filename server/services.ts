import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import {
  eraseMatchingRecordsFromBuffer,
  extractFileContent,
  runSourceExposureCheck,
  type CloudStorageAdapter,
  type LocalSimulatedObjectStorage,
  type SecretsManager,
  type StorageSourceConfig,
} from '../src/lib/cloud/index.ts';
import {
  classifyCell,
  containsRawPii,
  scanTable,
  scanText,
  type DetectorFinding,
  type PiiDataType,
} from '../src/lib/detectors/index.ts';
import { generateIncidentDraft, type DraftKind, type DraftLanguage } from '../src/lib/drafts/index.ts';
import { canonicalJson, sha256Hex } from '../src/lib/ledger/index.ts';
import {
  buildSalonCustomersCsv,
  buildStaffKycDocxBuffer,
  buildVendorPayoutsXlsxBuffer,
  evaluateDetectorBenchmark,
} from '../src/lib/synthetic/index.ts';
import type { AppConfig, ClockProvider } from './config.ts';
import type { DatabaseAdapter } from './db.ts';
import type { LedgerService } from './ledgerService.ts';

const SEVENTY_TWO_HOURS_MS = 72 * 60 * 60 * 1000;
const DPDP_EFFECTIVE_UTC = new Date('2027-05-12T18:30:00.000Z'); // 13 May 2027 00:00 IST

export interface SourceRecord {
  id: string;
  tenant_id: string;
  kind: 'azure_blob' | 'local_bucket' | 'upload_vault';
  display_name: string;
  config_ref: string;
  created_at: string;
  [key: string]: unknown;
}

export class BreachClockCoreService {
  private config: AppConfig;
  private db: DatabaseAdapter;
  private clock: ClockProvider;
  private ledger: LedgerService;
  private secrets: SecretsManager;
  public readonly localStorage: LocalSimulatedObjectStorage;
  public readonly azureStorage: CloudStorageAdapter;

  constructor(
    config: AppConfig,
    db: DatabaseAdapter,
    clock: ClockProvider,
    ledger: LedgerService,
    secrets: SecretsManager,
    localStorage: LocalSimulatedObjectStorage,
    azureStorage: CloudStorageAdapter
  ) {
    this.config = config;
    this.db = db;
    this.clock = clock;
    this.ledger = ledger;
    this.secrets = secrets;
    this.localStorage = localStorage;
    this.azureStorage = azureStorage;
  }

  tenantSalt(tenantId: string): string {
    return crypto.createHmac('sha256', this.config.dedupPepper).update(tenantId).digest('hex');
  }

  getAdapterForKind(kind: StorageSourceConfig['kind']): CloudStorageAdapter {
    return kind === 'azure_blob' ? this.azureStorage : this.localStorage;
  }

  async resolveSourceConfig(
    tenantId: string,
    sourceId: string
  ): Promise<{ id: string; kind: StorageSourceConfig['kind']; displayName: string; storageConfig: StorageSourceConfig }> {
    const res = await this.db.query<SourceRecord>(
      `SELECT id, tenant_id, kind, display_name, config_ref, created_at
       FROM sources WHERE tenant_id = $1 AND id = $2`,
      [tenantId, sourceId]
    );
    if (res.rows.length === 0) {
      throw new Error('Source not found');
    }
    const row = res.rows[0];
    const secretRaw = await this.secrets.getSecret(tenantId, row.config_ref);
    if (!secretRaw) {
      throw new Error('Source credentials missing from vault');
    }
    const storageConfig = JSON.parse(secretRaw) as StorageSourceConfig;
    return {
      id: row.id,
      kind: row.kind,
      displayName: row.display_name,
      storageConfig,
    };
  }

  async createSource(params: {
    tenantId: string;
    actor: string;
    kind: StorageSourceConfig['kind'];
    displayName: string;
    storageConfig: StorageSourceConfig;
  }) {
    const id = crypto.randomUUID();
    const configRef = `source-cfg-${id}`;
    const createdAt = this.clock.now().toISOString();
    await this.secrets.putSecret(params.tenantId, configRef, JSON.stringify(params.storageConfig));
    await this.db.query(
      `INSERT INTO sources (id, tenant_id, kind, display_name, config_ref, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [id, params.tenantId, params.kind, params.displayName.trim(), configRef, createdAt]
    );
    await this.ledger.appendEntry({
      tenantId: params.tenantId,
      actor: params.actor,
      eventType: 'SOURCE_CONNECTED',
      payload: {
        sourceId: id,
        kind: params.kind,
        displayName: params.displayName.trim(),
        containerOrBucket: params.storageConfig.containerOrBucket,
      },
    });
    return {
      id,
      kind: params.kind,
      displayName: params.displayName.trim(),
      configRef,
      createdAt,
    };
  }

  /**
   * Scans all objects into memory FIRST, then atomically replaces the source's findings inside a DB
   * transaction so a mid-scan failure NEVER wipes out the tenant's previous data map.
   */
  async startAndExecuteScan(params: {
    tenantId: string;
    sourceId: string;
    actor: string;
    maxSampleRows?: number;
  }): Promise<{
    scanRunId: string;
    status: string;
    coveragePct: number;
    filesScanned: number;
    findingsCount: number;
    durationMs: number;
    warnings: string[];
  }> {
    const source = await this.resolveSourceConfig(params.tenantId, params.sourceId);
    const adapter = this.getAdapterForKind(source.kind);
    const scanRunId = crypto.randomUUID();
    const startedAt = this.clock.now().toISOString();
    const t0 = performance.now();

    await this.db.query(
      `INSERT INTO scan_runs (id, tenant_id, source_id, started_at, status, coverage_pct)
       VALUES ($1, $2, $3, $4, 'RUNNING', 0)`,
      [scanRunId, params.tenantId, params.sourceId, startedAt]
    );

    await this.ledger.appendEntry({
      tenantId: params.tenantId,
      actor: params.actor,
      eventType: 'SCAN_STARTED',
      payload: { scanRunId, sourceId: params.sourceId, sourceKind: source.kind },
    });

    try {
      const objects = await adapter.listObjects(source.storageConfig);
      const salt = this.tenantSalt(params.tenantId);

      interface PendingFileResult {
        path: string;
        size: number;
        findings: DetectorFinding[];
        coverage: number;
        warnings: string[];
      }

      const pendingFiles: PendingFileResult[] = [];
      const allWarnings: string[] = [];

      for (const obj of objects) {
        const buf = await adapter.getObjectBuffer(source.storageConfig, obj.path);
        const extracted = extractFileContent(obj.path, buf);
        const fileFindings: DetectorFinding[] = [];
        let fileCoverage = extracted.extractionStatus === 'unsupported' ? 0 : 100;

        if (extracted.warnings.length > 0) {
          for (const w of extracted.warnings) {
            allWarnings.push(`${obj.path}: ${w}`);
          }
        }

        if (extracted.kind === 'tables' && extracted.tables) {
          const covs: number[] = [];
          for (const tbl of extracted.tables) {
            const res = scanTable(
              { ...tbl, maxSampleRows: params.maxSampleRows ?? 5000 },
              salt
            );
            fileFindings.push(...res.findings);
            covs.push(res.coveragePct);
          }
          fileCoverage = covs.length > 0 ? covs.reduce((a, b) => a + b, 0) / covs.length : 100;
        } else if (extracted.text !== undefined) {
          const res = scanText(extracted.text, salt, {
            locationLabel: `${obj.path}:body`,
            maxBytes: 512 * 1024,
          });
          fileFindings.push(...res.findings);
          fileCoverage =
            extracted.extractionStatus === 'unsupported'
              ? 0
              : extracted.extractionStatus === 'partial'
                ? Math.min(res.coveragePct, 50)
                : res.coveragePct;
        }

        pendingFiles.push({
          path: obj.path,
          size: obj.size,
          findings: fileFindings,
          coverage: fileCoverage,
          warnings: extracted.warnings,
        });
      }

      const totalCoverageSum = pendingFiles.reduce((acc, f) => acc + f.coverage, 0);
      const avgCoverage =
        pendingFiles.length > 0 ? Number((totalCoverageSum / pendingFiles.length).toFixed(2)) : 100;
      const durationMs = Math.max(1, Math.round(performance.now() - t0));
      const finishedAt = this.clock.now().toISOString();
      const summaryByType: Record<string, number> = {};
      let totalFindingsInserted = 0;

      // Atomic swap inside a single transaction
      await this.db.withTransaction(async (tx) => {
        await tx.query(
          `DELETE FROM findings WHERE tenant_id = $1 AND asset_id IN (SELECT id FROM assets WHERE tenant_id = $1 AND source_id = $2)`,
          [params.tenantId, params.sourceId]
        );

        for (const pf of pendingFiles) {
          const assetRes = await tx.query<{ id: string }>(
            `INSERT INTO assets (id, tenant_id, source_id, path, size, last_seen)
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (tenant_id, source_id, path)
             DO UPDATE SET size = EXCLUDED.size, last_seen = EXCLUDED.last_seen
             RETURNING id`,
            [crypto.randomUUID(), params.tenantId, params.sourceId, pf.path, pf.size, finishedAt]
          );
          const finalAssetId = assetRes.rows[0].id;
          for (const f of pf.findings) {
            await tx.query(
              `INSERT INTO findings
               (id, tenant_id, scan_run_id, asset_id, data_type, sensitivity, count, unique_count, location, masked_sample, confidence, reason)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
              [
                crypto.randomUUID(),
                params.tenantId,
                scanRunId,
                finalAssetId,
                f.dataType,
                f.sensitivity,
                f.count,
                f.uniqueCount,
                f.location,
                f.maskedSample,
                f.confidence,
                f.reason,
              ]
            );
            totalFindingsInserted += 1;
            summaryByType[f.dataType] = (summaryByType[f.dataType] ?? 0) + f.count;
          }
        }

        await tx.query(
          `UPDATE scan_runs
           SET finished_at = $3, coverage_pct = $4, files_scanned = $5, total_files = $6,
               duration_ms = $7, status = 'COMPLETED', warnings_json = $8::jsonb
           WHERE tenant_id = $1 AND id = $2`,
          [
            params.tenantId,
            scanRunId,
            finishedAt,
            avgCoverage,
            pendingFiles.length,
            pendingFiles.length,
            durationMs,
            JSON.stringify(allWarnings),
          ]
        );
      });

      await this.ledger.appendEntry({
        tenantId: params.tenantId,
        actor: params.actor,
        eventType: 'SCAN_FINISHED',
        payload: {
          scanRunId,
          sourceId: params.sourceId,
          filesScanned: pendingFiles.length,
          coveragePct: avgCoverage,
          durationMs,
          findingCountsByType: summaryByType,
          warningCount: allWarnings.length,
        },
      });

      return {
        scanRunId,
        status: 'COMPLETED',
        coveragePct: avgCoverage,
        filesScanned: pendingFiles.length,
        findingsCount: totalFindingsInserted,
        durationMs,
        warnings: allWarnings,
      };
    } catch (err) {
      const rawErr = err instanceof Error ? err.message : 'Scan failed';
      const safeErr = containsRawPii(rawErr).hasPii
        ? 'Scan failed (error message redacted to protect sensitive data)'
        : rawErr.slice(0, 300);
      await this.db.query(
        `UPDATE scan_runs SET finished_at = $3, status = 'FAILED', error_message = $4 WHERE tenant_id = $1 AND id = $2`,
        [params.tenantId, scanRunId, this.clock.now().toISOString(), safeErr]
      );
      throw err;
    }
  }

  async checkSourceExposure(params: {
    tenantId: string;
    sourceId: string;
    actor: string;
    autoRaiseIncident?: boolean;
  }) {
    const source = await this.resolveSourceConfig(params.tenantId, params.sourceId);
    const adapter = this.getAdapterForKind(source.kind);
    const allowedLocalOrigin =
      source.kind === 'local_bucket' || source.kind === 'upload_vault'
        ? this.localStorage.getBaseUrl()
        : null;
    const outcome = await runSourceExposureCheck(adapter, source.storageConfig, {
      allowedLocalOrigin,
      allowedHostSuffixes: source.kind === 'azure_blob' ? ['.blob.core.windows.net'] : undefined,
    });
    const checkedAt = this.clock.now().toISOString();
    const checkId = crypto.randomUUID();

    await this.db.query(
      `INSERT INTO exposure_checks
       (id, tenant_id, source_id, config_public, public_access_level, sample_url, anon_status, anon_length,
        encryption_at_rest, backups_configured, activity_logging, access_principals_json, checked_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13)`,
      [
        checkId,
        params.tenantId,
        params.sourceId,
        outcome.posture.configPublic,
        outcome.posture.publicAccessLevel,
        outcome.proof.sampleUrl,
        outcome.proof.statusCode,
        outcome.proof.contentLength,
        outcome.posture.encryptionAtRest,
        outcome.posture.backupsOrVersioning,
        outcome.posture.activityLogging,
        JSON.stringify(outcome.posture.accessPrincipals),
        checkedAt,
      ]
    );

    await this.ledger.appendEntry({
      tenantId: params.tenantId,
      actor: params.actor,
      eventType: outcome.isExposed ? 'EXPOSURE_DETECTED' : 'EXPOSURE_CHECKED',
      payload: {
        checkId,
        sourceId: params.sourceId,
        configPublic: outcome.posture.configPublic,
        publicAccessLevel: outcome.posture.publicAccessLevel,
        anonHttpStatus: outcome.proof.statusCode,
        anonContentLength: outcome.proof.contentLength,
        isExposed: outcome.isExposed,
      },
    });

    let incidentId: string | null = null;
    if (outcome.isExposed && (params.autoRaiseIncident ?? true)) {
      const existingOpen = await this.db.query<{ id: string }>(
        `SELECT id FROM incidents
         WHERE tenant_id = $1 AND source_id = $2 AND state NOT IN ('CLOSED', 'FALSE_POSITIVE')
         ORDER BY created_at DESC LIMIT 1`,
        [params.tenantId, params.sourceId]
      );
      if (existingOpen.rows.length > 0) {
        incidentId = existingOpen.rows[0].id;
      } else {
        const findingAgg = await this.db.query<{ data_type: PiiDataType; total_count: string }>(
          `SELECT f.data_type, SUM(f.count)::text AS total_count
           FROM findings f
           JOIN assets a ON a.id = f.asset_id
           WHERE f.tenant_id = $1 AND a.source_id = $2
           GROUP BY f.data_type`,
          [params.tenantId, params.sourceId]
        );
        const affectedTypes = findingAgg.rows.map((r) => r.data_type);
        const totalRecords = findingAgg.rows.reduce((acc, r) => acc + Number(r.total_count), 0);
        const awareAt = this.clock.now();
        const deadlineAt = new Date(awareAt.getTime() + SEVENTY_TWO_HOURS_MS);
        incidentId = crypto.randomUUID();
        const summary = {
          sourceDisplayName: source.displayName,
          sourceKind: source.kind,
          affectedDataTypes: affectedTypes,
          estimatedRecordCount: totalRecords,
          exposureHttpStatus: outcome.proof.statusCode,
          exposureContentLength: outcome.proof.contentLength,
          sampleUrl: outcome.proof.sampleUrl,
        };
        await this.db.query(
          `INSERT INTO incidents
           (id, tenant_id, source_id, title, state, aware_at, deadline_at, summary_json, created_by, created_at)
           VALUES ($1, $2, $3, $4, 'DETECTED', $5, $6, $7::jsonb, $8, $9)`,
          [
            incidentId,
            params.tenantId,
            params.sourceId,
            `Public Cloud Exposure Detected — ${source.displayName}`,
            awareAt.toISOString(),
            deadlineAt.toISOString(),
            JSON.stringify(summary),
            params.actor,
            awareAt.toISOString(),
          ]
        );
        await this.ledger.appendEntry({
          tenantId: params.tenantId,
          actor: params.actor,
          eventType: 'INCIDENT_CREATED',
          payload: {
            incidentId,
            sourceId: params.sourceId,
            state: 'DETECTED',
            awareAtUtc: awareAt.toISOString(),
            deadlineAtUtc: deadlineAt.toISOString(),
            affectedDataTypes: affectedTypes,
            estimatedRecordCount: totalRecords,
            anonHttpStatus: outcome.proof.statusCode,
          },
        });
      }
    }

    return {
      checkId,
      sourceId: params.sourceId,
      isExposed: outcome.isExposed,
      configPublic: outcome.posture.configPublic,
      publicAccessLevel: outcome.posture.publicAccessLevel,
      sampleUrl: outcome.proof.sampleUrl,
      anonStatus: outcome.proof.statusCode,
      anonLength: outcome.proof.contentLength,
      checkedAt,
      incidentId,
      ...(outcome.proof.blockedReason ? { blockedReason: outcome.proof.blockedReason } : {}),
    };
  }

  async confirmOrUpdateIncidentClock(params: {
    tenantId: string;
    incidentId: string;
    actor: string;
    confirmedAwareAtUtc?: string;
    reason?: string;
  }) {
    const incRes = await this.db.query<{
      id: string;
      state: string;
      aware_at: Date | string;
      deadline_at: Date | string;
    }>(
      `SELECT id, state, aware_at, deadline_at FROM incidents WHERE tenant_id = $1 AND id = $2`,
      [params.tenantId, params.incidentId]
    );
    if (incRes.rows.length === 0) {
      throw new Error('Incident not found');
    }
    const inc = incRes.rows[0];
    const prevAwareIso = new Date(inc.aware_at).toISOString();
    let nextAware = new Date(inc.aware_at);
    if (params.confirmedAwareAtUtc) {
      const parsed = new Date(params.confirmedAwareAtUtc);
      if (Number.isNaN(parsed.getTime())) {
        throw new Error('Invalid confirmedAwareAtUtc ISO timestamp');
      }
      if (parsed.getTime() > this.clock.now().getTime() + 5 * 60 * 1000) {
        throw new Error('Invalid confirmedAwareAtUtc: cannot be in the future');
      }
      nextAware = parsed;
    }
    const nextDeadline = new Date(nextAware.getTime() + SEVENTY_TWO_HOURS_MS);
    const nextState =
      inc.state === 'DETECTED' || inc.state === 'TRIAGE' ? 'CONFIRMED' : inc.state;

    await this.db.query(
      `UPDATE incidents SET state = $3, aware_at = $4, deadline_at = $5 WHERE tenant_id = $1 AND id = $2`,
      [
        params.tenantId,
        params.incidentId,
        nextState,
        nextAware.toISOString(),
        nextDeadline.toISOString(),
      ]
    );
    if (nextAware.toISOString() !== prevAwareIso) {
      await this.ledger.appendEntry({
        tenantId: params.tenantId,
        actor: params.actor,
        eventType: 'INCIDENT_CLOCK_UPDATED',
        payload: {
          incidentId: params.incidentId,
          previousAwareAtUtc: prevAwareIso,
          confirmedAwareAtUtc: nextAware.toISOString(),
          recomputedDeadlineAtUtc: nextDeadline.toISOString(),
          reason: params.reason ?? 'Owner confirmed legal awareness timestamp',
        },
      });
    }
    await this.ledger.appendEntry({
      tenantId: params.tenantId,
      actor: params.actor,
      eventType: 'INCIDENT_STATE_CHANGED',
      payload: {
        incidentId: params.incidentId,
        fromState: inc.state,
        toState: nextState,
        deadlineAtUtc: nextDeadline.toISOString(),
      },
    });
    return {
      incidentId: params.incidentId,
      state: nextState,
      awareAtUtc: nextAware.toISOString(),
      deadlineAtUtc: nextDeadline.toISOString(),
    };
  }

  async markIncidentFalsePositive(params: {
    tenantId: string;
    incidentId: string;
    actor: string;
    reason: string;
  }) {
    if (!params.reason || params.reason.trim().length < 5) {
      throw new Error('A written reason (minimum 5 characters) is required to mark FALSE_POSITIVE');
    }
    const res = await this.db.query<{ state: string }>(
      `UPDATE incidents
       SET state = 'FALSE_POSITIVE', false_positive_reason = $3
       WHERE tenant_id = $1 AND id = $2
       RETURNING state`,
      [params.tenantId, params.incidentId, params.reason.trim()]
    );
    if (res.rows.length === 0) {
      throw new Error('Incident not found');
    }
    await this.ledger.appendEntry({
      tenantId: params.tenantId,
      actor: params.actor,
      eventType: 'INCIDENT_STATE_CHANGED',
      payload: {
        incidentId: params.incidentId,
        toState: 'FALSE_POSITIVE',
        reason: params.reason.trim(),
      },
    });
  }

  async requestBoardExtension(params: {
    tenantId: string;
    incidentId: string;
    actor: string;
    reason: string;
  }) {
    const nowIso = this.clock.now().toISOString();
    const res = await this.db.query(
      `UPDATE incidents
       SET extension_requested_at = $3, extension_reason = $4
       WHERE tenant_id = $1 AND id = $2
       RETURNING id`,
      [params.tenantId, params.incidentId, nowIso, params.reason.trim()]
    );
    if (res.rows.length === 0) {
      throw new Error('Incident not found');
    }
    await this.ledger.appendEntry({
      tenantId: params.tenantId,
      actor: params.actor,
      eventType: 'EXTENSION_REQUESTED',
      payload: {
        incidentId: params.incidentId,
        requestedAtUtc: nowIso,
        reason: params.reason.trim(),
        note: 'Deadline NOT auto-extended; awaiting official Data Protection Board decision.',
      },
    });
  }

  async generateDraftsForIncident(params: {
    tenantId: string;
    incidentId: string;
    actor: string;
    kinds: DraftKind[];
    languages: DraftLanguage[];
    actionsTaken?: string[];
    rootCause?: string | null;
    remedialSteps?: string[];
    customerNoticesDispatched?: string | null;
    operatorNote?: string;
  }) {
    const incRes = await this.db.query<{
      id: string;
      source_id: string | null;
      state: string;
      aware_at: Date | string;
      deadline_at: Date | string;
      summary_json: Record<string, unknown> | string;
    }>(
      `SELECT id, source_id, state, aware_at, deadline_at, summary_json
       FROM incidents WHERE tenant_id = $1 AND id = $2`,
      [params.tenantId, params.incidentId]
    );
    if (incRes.rows.length === 0) {
      throw new Error('Incident not found');
    }
    const inc = incRes.rows[0];
    const summary = (
      typeof inc.summary_json === 'string' ? JSON.parse(inc.summary_json) : inc.summary_json
    ) as {
      sourceKind?: string;
      affectedDataTypes?: PiiDataType[];
      estimatedRecordCount?: number;
      exposureHttpStatus?: number | null;
    };
    const tenantRes = await this.db.query<{ name: string; contact_email: string | null }>(
      `SELECT name, contact_email FROM tenants WHERE id = $1`,
      [params.tenantId]
    );
    const tenant = tenantRes.rows[0];

    const createdDrafts = [];
    for (const kind of params.kinds) {
      for (const language of params.languages) {
        const result = await generateIncidentDraft(
          kind,
          language,
          {
            incidentId: inc.id,
            businessName: tenant?.name ?? 'Registered Business',
            contactEmail: tenant?.contact_email,
            sourceKind: summary.sourceKind ?? 'cloud_storage',
            dataTypes: summary.affectedDataTypes ?? [],
            estimatedFindingCount: Number(summary.estimatedRecordCount ?? 0),
            configPublic: true,
            anonHttpStatus: summary.exposureHttpStatus ?? null,
            awareAtUtc: new Date(inc.aware_at).toISOString(),
            deadline72hUtc: new Date(inc.deadline_at).toISOString(),
            knownCause: params.rootCause,
            actionsTaken: params.actionsTaken,
            remedialSteps: params.remedialSteps,
            noticesSentRecord: params.customerNoticesDispatched,
            untrustedOperatorNote: params.operatorNote,
          },
          {
            endpoint: this.config.azureOpenAiEndpoint,
            apiKey: this.config.azureOpenAiApiKey,
            deployment: this.config.azureOpenAiDeployment,
            apiVersion: this.config.azureOpenAiApiVersion,
          }
        );

        const draftId = crypto.randomUUID();
        const nowIso = this.clock.now().toISOString();
        const proofPayload = {
          ...result.redactionProof,
          ...(result.fallbackReason ? { fallbackReason: result.fallbackReason } : {}),
        };
        await this.db.query(
          `INSERT INTO drafts
           (id, tenant_id, incident_id, kind, language, body, redaction_proof_json, generation_mode, status, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, 'DRAFT', $9)`,
          [
            draftId,
            params.tenantId,
            params.incidentId,
            kind,
            language,
            result.body,
            JSON.stringify(proofPayload),
            result.generationMode,
            nowIso,
          ]
        );
        await this.ledger.appendEntry({
          tenantId: params.tenantId,
          actor: params.actor,
          eventType: 'DRAFT_GENERATED',
          payload: {
            draftId,
            incidentId: params.incidentId,
            kind,
            language,
            generationMode: result.generationMode,
            scrubbedTokenCount: result.redactionProof.scrubbedTokenCount,
            draftSha256: sha256Hex(result.body),
          },
        });
        createdDrafts.push({
          id: draftId,
          kind,
          language,
          body: result.body,
          generationMode: result.generationMode,
          fallbackReason: result.fallbackReason,
          redactionProof: proofPayload,
          status: 'DRAFT',
          createdAt: nowIso,
        });
      }
    }

    if (inc.state === 'DETECTED' || inc.state === 'CONFIRMED') {
      await this.db.query(
        `UPDATE incidents SET state = 'DRAFTED' WHERE tenant_id = $1 AND id = $2`,
        [params.tenantId, params.incidentId]
      );
    }

    return createdDrafts;
  }

  async approveDraft(params: {
    tenantId: string;
    draftId: string;
    actor: string;
    closeIncidentIfComplete?: boolean;
  }) {
    const nowIso = this.clock.now().toISOString();
    const res = await this.db.query<{
      id: string;
      incident_id: string;
      kind: string;
      language: string;
      body: string;
    }>(
      `UPDATE drafts
       SET status = 'APPROVED', approved_by = $3, approved_at = $4
       WHERE tenant_id = $1 AND id = $2
       RETURNING id, incident_id, kind, language, body`,
      [params.tenantId, params.draftId, params.actor, nowIso]
    );
    if (res.rows.length === 0) {
      throw new Error('Draft not found');
    }
    const draft = res.rows[0];
    await this.ledger.appendEntry({
      tenantId: params.tenantId,
      actor: params.actor,
      eventType: 'DRAFT_APPROVED',
      payload: {
        draftId: draft.id,
        incidentId: draft.incident_id,
        kind: draft.kind,
        language: draft.language,
        approvedDraftSha256: sha256Hex(draft.body),
      },
    });
    if (params.closeIncidentIfComplete) {
      await this.db.query(
        `UPDATE incidents SET state = 'CLOSED' WHERE tenant_id = $1 AND id = $2`,
        [params.tenantId, draft.incident_id]
      );
      await this.ledger.appendEntry({
        tenantId: params.tenantId,
        actor: params.actor,
        eventType: 'INCIDENT_STATE_CHANGED',
        payload: {
          incidentId: draft.incident_id,
          toState: 'CLOSED',
          note: 'Owner approved draft and marked incident prepared/closed.',
        },
      });
    }
    return { draftId: draft.id, status: 'APPROVED', approvedAt: nowIso };
  }

  async checkAndEmitIncidentReminders(): Promise<number> {
    const open = await this.db.query<{
      id: string;
      tenant_id: string;
      aware_at: Date | string;
      deadline_at: Date | string;
      reminders_sent_json: number[] | string;
    }>(
      `SELECT id, tenant_id, aware_at, deadline_at, reminders_sent_json
       FROM incidents
       WHERE state NOT IN ('CLOSED', 'FALSE_POSITIVE')`
    );
    const nowMs = this.clock.now().getTime();
    let emitted = 0;
    const milestones = [24, 48, 66];
    for (const row of open.rows) {
      const elapsedHrs = (nowMs - new Date(row.aware_at).getTime()) / (3600 * 1000);
      const sent: number[] = Array.isArray(row.reminders_sent_json)
        ? row.reminders_sent_json
        : JSON.parse(String(row.reminders_sent_json || '[]'));
      let changed = false;
      for (const m of milestones) {
        if (elapsedHrs >= m && !sent.includes(m)) {
          sent.push(m);
          changed = true;
          emitted += 1;
          await this.ledger.appendEntry({
            tenantId: row.tenant_id,
            actor: 'clock-worker',
            eventType: 'REMINDER_TRIGGERED',
            payload: {
              incidentId: row.id,
              milestoneHoursElapsed: m,
              hoursRemainingTo72h: Math.max(0, Number((72 - elapsedHrs).toFixed(2))),
              deadlineAtUtc: new Date(row.deadline_at).toISOString(),
            },
          });
        }
      }
      if (changed) {
        await this.db.query(
          `UPDATE incidents SET reminders_sent_json = $3::jsonb WHERE tenant_id = $1 AND id = $2`,
          [row.tenant_id, row.id, JSON.stringify(sent)]
        );
      }
    }
    return emitted;
  }

  async computeReadinessIndicators(tenantId: string) {
    const [tenantRes, scansRes, expRes, openIncRes] = await Promise.all([
      this.db.query<{ contact_email: string | null; runbook_reviewed_at: Date | string | null }>(
        `SELECT contact_email, runbook_reviewed_at FROM tenants WHERE id = $1`,
        [tenantId]
      ),
      this.db.query<{ finished_at: Date | string; coverage_pct: string }>(
        `SELECT finished_at, coverage_pct FROM scan_runs
         WHERE tenant_id = $1 AND status = 'COMPLETED'
         ORDER BY finished_at DESC LIMIT 1`,
        [tenantId]
      ),
      this.db.query<{
        source_id: string;
        config_public: boolean;
        anon_status: number | null;
        encryption_at_rest: boolean;
        backups_configured: boolean;
        activity_logging: boolean;
        access_principals_json: string[] | string;
      }>(
        `SELECT DISTINCT ON (source_id)
           source_id, config_public, anon_status, encryption_at_rest,
           backups_configured, activity_logging, access_principals_json
         FROM exposure_checks
         WHERE tenant_id = $1
         ORDER BY source_id, checked_at DESC`,
        [tenantId]
      ),
      this.db.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM incidents WHERE tenant_id = $1 AND state NOT IN ('CLOSED', 'FALSE_POSITIVE')`,
        [tenantId]
      ),
    ]);
    const now = this.clock.now();
    const tenant = tenantRes.rows[0];
    const latestScan = scansRes.rows[0];
    const scanAgeDays = latestScan
      ? (now.getTime() - new Date(latestScan.finished_at).getTime()) / (86400 * 1000)
      : Infinity;
    const scanCoverage = latestScan ? Number(latestScan.coverage_pct) : 0;
    const expRows = expRes.rows;
    const hasChecks = expRows.length > 0;
    const anyExposed = expRows.some((r) => r.config_public || r.anon_status === 200);
    const allEncrypted = hasChecks && expRows.every((r) => r.encryption_at_rest);
    const allBackups = hasChecks && expRows.every((r) => r.backups_configured);
    const allLogging = hasChecks && expRows.every((r) => r.activity_logging);
    const allAccessReviewed =
      hasChecks &&
      expRows.every((r) => {
        const list = Array.isArray(r.access_principals_json)
          ? r.access_principals_json
          : JSON.parse(String(r.access_principals_json || '[]'));
        return list.length > 0;
      });

    const checks = [
      {
        id: 'inventory_fresh',
        label: 'Data inventory exists and is fresh',
        howMeasured: 'Last scan age <= 7 days and coverage >= 80%',
        passed: Boolean(latestScan && scanAgeDays <= 7 && scanCoverage >= 80),
        detail: latestScan
          ? `Coverage ${scanCoverage}% (${scanAgeDays < 1 ? 'scanned today' : `${scanAgeDays.toFixed(1)}d ago`})`
          : 'No completed scan yet',
      },
      {
        id: 'no_public_exposure',
        label: 'No publicly reachable personal data',
        howMeasured: 'Cloud ACL config check + anonymous HTTP GET proof != 200',
        passed: hasChecks && !anyExposed,
        detail: !hasChecks
          ? 'Exposure check not run yet'
          : anyExposed
            ? 'EXPOSED — Public anonymous read detected'
            : 'All checked sources private (HTTP 403)',
      },
      {
        id: 'encryption_at_rest',
        label: 'Storage encryption at rest enabled',
        howMeasured: 'Cloud storage encryption configuration read',
        passed: allEncrypted,
        detail: allEncrypted ? 'SSE / AES-256 enabled on connected sources' : 'Unverified',
      },
      {
        id: 'access_reviewed',
        label: 'Access reviewed (least-privilege principals)',
        howMeasured: 'Principal roster read per connected source',
        passed: allAccessReviewed,
        detail: allAccessReviewed ? 'Reader roster documented' : 'No source access list',
      },
      {
        id: 'backups_configured',
        label: 'Backups / object versioning configured',
        howMeasured: 'Cloud storage versioning & backup configuration read',
        passed: allBackups,
        detail: allBackups ? 'Versioning / backup enabled' : 'Versioning not confirmed',
      },
      {
        id: 'activity_logging',
        label: 'Activity logging on and retained',
        howMeasured: 'Cloud storage diagnostic/audit log setting read',
        passed: allLogging,
        detail: allLogging ? 'Storage audit logs enabled' : 'Audit logging off or unverified',
      },
      {
        id: 'breach_runbook_ready',
        label: 'Breach runbook and EN/TE/HI templates ready',
        howMeasured: 'Templates verified and reviewed by business owner',
        passed: Boolean(tenant?.runbook_reviewed_at),
        detail: tenant?.runbook_reviewed_at ? 'Templates & runbook reviewed' : 'Pending owner review',
      },
      {
        id: 'contact_published',
        label: 'Contact point for Data Principals published',
        howMeasured: 'Owner-configured privacy/grievance email',
        passed: Boolean(tenant?.contact_email),
        detail: tenant?.contact_email || 'Not configured',
      },
    ];
    const passedCount = checks.filter((c) => c.passed).length;
    const scorePct = Math.round((passedCount / checks.length) * 100);
    const msToEffective = DPDP_EFFECTIVE_UTC.getTime() - now.getTime();
    const daysToMay2027 = Math.max(0, Math.ceil(msToEffective / (86400 * 1000)));
    return {
      disclaimer:
        'Readiness indicators based on connected sources and owner attestations — NOT legal certification or compliance guarantee.',
      scorePct,
      passedCount,
      totalChecks: checks.length,
      dpdpEffectiveDateIst: '13 May 2027',
      daysToEffectiveDate: daysToMay2027,
      openIncidentsCount: Number(openIncRes.rows[0]?.cnt ?? 0),
      lastScanFinishedAt: latestScan ? new Date(latestScan.finished_at).toISOString() : null,
      lastScanCoveragePct: scanCoverage,
      checks,
    };
  }

  /**
   * Demo-only Data-Principal intake.
   * Never records identity_verified=TRUE from a client-supplied checkbox.
   */
  async submitDataPrincipalRequest(params: {
    tenantSlug: string;
    requesterName: string;
    identifierValue: string;
    kind: 'ACCESS' | 'ERASURE';
    otpConfirmed: boolean;
  }) {
    const tenantRes = await this.db.query<{ id: string }>(
      `SELECT id FROM tenants WHERE slug = $1`,
      [params.tenantSlug]
    );
    if (tenantRes.rows.length === 0) {
      throw new Error('Business tenant slug not found');
    }
    const tenantId = tenantRes.rows[0].id;
    const salt = this.tenantSalt(tenantId);
    const classified =
      classifyCell(params.identifierValue, 'email', ['email'], salt) ??
      classifyCell(params.identifierValue, 'phone', ['phone'], salt);
    if (!classified) {
      throw new Error('Please provide a valid email address or 10-digit Indian mobile number for identity lookup');
    }
    if (!params.otpConfirmed) {
      throw new Error('Demo acknowledgement checkbox is required before submitting a simulated request');
    }
    const requestId = crypto.randomUUID();
    const now = this.clock.now();
    const dueAt = new Date(now.getTime() + 14 * 86400 * 1000);
    await this.db.query(
      `INSERT INTO requests
       (id, tenant_id, requester_name, identifier_type, requester_identifier_masked, requester_lookup_hash,
        identity_verified, kind, state, retention_checked, due_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, FALSE, $7, 'RECEIVED', FALSE, $8, $9)`,
      [
        requestId,
        tenantId,
        params.requesterName.trim().slice(0, 80),
        classified.dataType,
        classified.maskedSample,
        classified.dedupHash,
        params.kind,
        dueAt.toISOString(),
        now.toISOString(),
      ]
    );
    await this.ledger.appendEntry({
      tenantId,
      actor: 'public-intake-demo',
      eventType: 'DATA_REQUEST_RECEIVED',
      payload: {
        requestId,
        kind: params.kind,
        identifierType: classified.dataType,
        maskedIdentifier: classified.maskedSample,
        identityVerified: false,
        verificationStatus: 'DEMO_SIMULATED_UNVERIFIED',
        dueAtUtc: dueAt.toISOString(),
      },
    });
    return {
      requestId,
      kind: params.kind,
      maskedIdentifier: classified.maskedSample,
      identityVerified: false,
      dueAtUtc: dueAt.toISOString(),
      state: 'RECEIVED',
    };
  }

  async fulfillDataPrincipalRequest(params: {
    tenantId: string;
    requestId: string;
    actor: string;
    retentionChecked: boolean;
  }) {
    const reqRes = await this.db.query<{
      id: string;
      kind: 'ACCESS' | 'ERASURE';
      state: string;
      identifier_type: string;
      requester_identifier_masked: string;
      requester_lookup_hash: string;
    }>(
      `SELECT id, kind, state, identifier_type, requester_identifier_masked, requester_lookup_hash
       FROM requests WHERE tenant_id = $1 AND id = $2`,
      [params.tenantId, params.requestId]
    );
    if (reqRes.rows.length === 0) {
      throw new Error('Request not found');
    }
    const reqRow = reqRes.rows[0];
    if (reqRow.state === 'COMPLETED') {
      throw new Error('Invalid request: already fulfilled');
    }
    if (reqRow.kind === 'ERASURE' && !params.retentionChecked) {
      throw new Error(
        'RETENTION_CHECK_REQUIRED: Owner must confirm statutory tax/accounting retention duties were checked before executing erasure'
      );
    }
    const sourcesRes = await this.db.query<{ id: string }>(
      `SELECT id FROM sources WHERE tenant_id = $1`,
      [params.tenantId]
    );
    const salt = this.tenantSalt(params.tenantId);
    const executedAt = this.clock.now().toISOString();
    const perSourceResults: Array<{
      sourceId: string;
      sourceName: string;
      file: string;
      rowsBefore: number;
      rowsAfter: number;
      matchedOrRemoved: number;
    }> = [];
    const skippedUnsupportedFiles: string[] = [];

    for (const srcRow of sourcesRes.rows) {
      const src = await this.resolveSourceConfig(params.tenantId, srcRow.id);
      const adapter = this.getAdapterForKind(src.kind);
      const objects = await adapter.listObjects(src.storageConfig);
      for (const obj of objects) {
        const buf = await adapter.getObjectBuffer(src.storageConfig, obj.path);
        const res = eraseMatchingRecordsFromBuffer({
          filename: obj.path,
          buffer: buf,
          targetDedupHash: reqRow.requester_lookup_hash,
          tenantSalt: salt,
        });
        if (!res.supported && res.warning) {
          skippedUnsupportedFiles.push(res.warning);
        }
        if (reqRow.kind === 'ERASURE' && res.removedCount > 0) {
          await adapter.putObjectBuffer(src.storageConfig, obj.path, res.updatedBuffer);
        }
        if (res.rowsBefore > 0) {
          perSourceResults.push({
            sourceId: src.id,
            sourceName: src.displayName,
            file: obj.path,
            rowsBefore: res.rowsBefore,
            rowsAfter: reqRow.kind === 'ERASURE' ? res.rowsAfter : res.rowsBefore,
            matchedOrRemoved: res.removedCount,
          });
        }
      }
      if (reqRow.kind === 'ERASURE') {
        await this.startAndExecuteScan({
          tenantId: params.tenantId,
          sourceId: src.id,
          actor: params.actor,
        });
      }
    }

    const totalAffected = perSourceResults.reduce((s, r) => s + r.matchedOrRemoved, 0);
    const countsDigest = sha256Hex(canonicalJson(perSourceResults));
    const receipt = {
      receiptVersion: 'BC1-RECEIPT-1.0',
      requestId: reqRow.id,
      kind: reqRow.kind,
      maskedIdentifier: reqRow.requester_identifier_masked,
      executedAtUtc: executedAt,
      executedBy: params.actor,
      retentionDutiesChecked: params.retentionChecked,
      totalRecordsMatchedOrRemoved: totalAffected,
      perSourceBreakdown: perSourceResults,
      skippedUnsupportedFiles,
      beforeAfterCountsSha256: countsDigest,
      scopeDisclaimer:
        'This receipt proves inspection/deletion across connected BreachClock CSV/JSON storage sources ONLY. XLSX/DOCX/PDF files listed in skippedUnsupportedFiles, offline spreadsheets, WhatsApp exports, or records retained under statutory tax/legal obligations require manual review.',
    };

    const ledgerEntry = await this.ledger.appendEntry({
      tenantId: params.tenantId,
      actor: params.actor,
      eventType: reqRow.kind === 'ERASURE' ? 'ERASURE_EXECUTED' : 'ACCESS_REQUEST_FULFILLED',
      payload: {
        requestId: reqRow.id,
        kind: reqRow.kind,
        maskedIdentifier: reqRow.requester_identifier_masked,
        recordsAffected: totalAffected,
        skippedUnsupportedCount: skippedUnsupportedFiles.length,
        beforeAfterCountsSha256: countsDigest,
      },
    });

    const fullReceipt = {
      ...receipt,
      ledgerSeq: ledgerEntry.seq,
      ledgerEntryHash: ledgerEntry.entry_hash,
    };

    await this.db.query(
      `UPDATE requests
       SET state = 'COMPLETED', retention_checked = $3, receipt_json = $4::jsonb
       WHERE tenant_id = $1 AND id = $2`,
      [params.tenantId, reqRow.id, params.retentionChecked, JSON.stringify(fullReceipt)]
    );
    return fullReceipt;
  }

  /**
   * Seeds or resets the synthetic demo tenant ("Priya's Glow Salon & Spa") + a second isolated non-demo tenant.
   */
  async seedOrResetDemoEnvironment(resetExistingDemo: boolean = false): Promise<{
    demoTenantId: string;
    demoSourceId: string;
    secondTenantId: string;
  }> {
    let secondTenantId = 'tenant-apex-clinic';
    const existingSecond = await this.db.query<{ id: string }>(
      `SELECT id FROM tenants WHERE slug = 'apex-clinic-hyd'`
    );
    if (existingSecond.rows.length === 0) {
      await this.db.query(
        `INSERT INTO tenants (id, slug, name, is_demo, contact_email, created_at)
         VALUES ($1, 'apex-clinic-hyd', 'Apex Dental Clinic (Non-Demo Tenant B)', FALSE, 'privacy@apex-clinic.invalid', $2)`,
        [secondTenantId, this.clock.now().toISOString()]
      );
      const hashB = await bcrypt.hash('ClinicPass123!', 10);
      await this.db.query(
        `INSERT INTO users (id, tenant_id, auth_uid, email, password_hash, role, created_at)
         VALUES ($1, $2, 'uid-clinic-owner', 'dr.rao@apex-clinic.in', $3, 'owner', $4)`,
        [crypto.randomUUID(), secondTenantId, hashB, this.clock.now().toISOString()]
      );
    } else {
      secondTenantId = existingSecond.rows[0].id;
    }

    const demoSlug = 'priya-glow-salon';
    const existingDemo = await this.db.query<{ id: string }>(
      `SELECT id FROM tenants WHERE slug = $1`,
      [demoSlug]
    );
    if (existingDemo.rows.length > 0 && !resetExistingDemo) {
      const srcRes = await this.db.query<{ id: string }>(
        `SELECT id FROM sources WHERE tenant_id = $1 ORDER BY created_at ASC LIMIT 1`,
        [existingDemo.rows[0].id]
      );
      return {
        demoTenantId: existingDemo.rows[0].id,
        demoSourceId: srcRes.rows[0]?.id ?? '',
        secondTenantId,
      };
    }

    if (existingDemo.rows.length > 0 && resetExistingDemo) {
      await this.db.query(`DELETE FROM tenants WHERE id = $1`, [existingDemo.rows[0].id]);
    }

    const demoTenantId = 'tenant-priya-salon-demo';
    const nowIso = this.clock.now().toISOString();
    await this.db.query(
      `INSERT INTO tenants (id, slug, name, is_demo, contact_email, runbook_reviewed_at, created_at)
       VALUES ($1, $2, $3, TRUE, 'privacy@priya-salon-demo.in', $4, $4)`,
      [demoTenantId, demoSlug, "Priya's Glow Salon & Spa (Synthetic Demo)", nowIso]
    );

    const [ownerHash, analystHash] = await Promise.all([
      bcrypt.hash('DemoPass123!', 10),
      bcrypt.hash('AnalystPass123!', 10),
    ]);
    await this.db.query(
      `INSERT INTO users (id, tenant_id, auth_uid, email, password_hash, role, created_at)
       VALUES
         ($1, $3, 'uid-priya-owner', 'priya@salon-demo.in', $4, 'owner', $6),
         ($2, $3, 'uid-priya-analyst', 'analyst@salon-demo.in', $5, 'analyst', $6)`,
      [crypto.randomUUID(), crypto.randomUUID(), demoTenantId, ownerHash, analystHash, nowIso]
    );

    await this.ledger.appendEntry({
      tenantId: demoTenantId,
      actor: 'system-seed',
      eventType: resetExistingDemo ? 'DEMO_RESET' : 'TENANT_BOOTSTRAPPED',
      payload: {
        tenantSlug: demoSlug,
        syntheticDataOnly: true,
      },
    });

    const bucketName = 'priya-salon-cloud-records';
    this.localStorage.clearBucket(bucketName);
    const storageCfg: StorageSourceConfig = {
      kind: 'local_bucket',
      containerOrBucket: bucketName,
    };
    await this.localStorage.setPublicAccessForDemo(storageCfg, false);
    await this.localStorage.putObjectBuffer(
      storageCfg,
      'salon_vip_members_2026.csv',
      Buffer.from(buildSalonCustomersCsv(60, 20270513), 'utf8')
    );
    await this.localStorage.putObjectBuffer(
      storageCfg,
      'vendor_payouts_bank.xlsx',
      buildVendorPayoutsXlsxBuffer(25, 90901)
    );
    await this.localStorage.putObjectBuffer(
      storageCfg,
      'franchise_staff_kyc_notes.docx',
      buildStaffKycDocxBuffer(77711)
    );

    const createdSource = await this.createSource({
      tenantId: demoTenantId,
      actor: 'priya@salon-demo.in',
      kind: 'local_bucket',
      displayName: 'Azure Blob Demo Container (priya-salon-cloud-records)',
      storageConfig: storageCfg,
    });

    await this.startAndExecuteScan({
      tenantId: demoTenantId,
      sourceId: createdSource.id,
      actor: 'priya@salon-demo.in',
    });

    await this.checkSourceExposure({
      tenantId: demoTenantId,
      sourceId: createdSource.id,
      actor: 'priya@salon-demo.in',
    });

    await this.ledger.createCheckpoint(demoTenantId, 'initial-demo-seed');

    return {
      demoTenantId,
      demoSourceId: createdSource.id,
      secondTenantId,
    };
  }

  getDetectorBenchmarkSummary() {
    return evaluateDetectorBenchmark(35, 20270513);
  }
}
