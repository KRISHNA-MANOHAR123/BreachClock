import { DefaultAzureCredential } from '@azure/identity';
import { SecretClient } from '@azure/keyvault-secrets';
import { ServiceBusClient } from '@azure/service-bus';

export interface SecretsManager {
  putSecret(tenantId: string, configRef: string, secretJson: string): Promise<void>;
  getSecret(tenantId: string, configRef: string): Promise<string | null>;
}

/**
 * Azure Key Vault Secrets Manager Adapter.
 */
export class AzureKeyVaultSecretsManager implements SecretsManager {
  private client: SecretClient;

  constructor(vaultUrl: string) {
    this.client = new SecretClient(vaultUrl, new DefaultAzureCredential());
  }

  private toKeyName(tenantId: string, configRef: string): string {
    return `bc-${tenantId}-${configRef}`.replace(/[^a-zA-Z0-9-]/g, '-').slice(0, 127);
  }

  async putSecret(tenantId: string, configRef: string, secretJson: string): Promise<void> {
    await this.client.setSecret(this.toKeyName(tenantId, configRef), secretJson);
  }

  async getSecret(tenantId: string, configRef: string): Promise<string | null> {
    try {
      const res = await this.client.getSecret(this.toKeyName(tenantId, configRef));
      return res.value ?? null;
    } catch {
      return null;
    }
  }
}

export interface ScanJobPayload {
  jobType: 'SCAN_SOURCE' | 'CHECK_EXPOSURE';
  tenantId: string;
  sourceId: string;
  scanRunId?: string;
  requestedBy: string;
}

export interface JobQueueAdapter {
  enqueue(job: ScanJobPayload): Promise<void>;
  subscribe(handler: (job: ScanJobPayload) => Promise<void>): void;
}

/**
 * Fast in-process async queue for local & single-container deployment.
 */
export class InProcessJobQueue implements JobQueueAdapter {
  private handlers: Array<(job: ScanJobPayload) => Promise<void>> = [];

  async enqueue(job: ScanJobPayload): Promise<void> {
    for (const handler of this.handlers) {
      queueMicrotask(() => {
        handler(job).catch((err) => {
          console.error('[BreachClock Queue Error]', err instanceof Error ? err.message : 'Unknown error');
        });
      });
    }
  }

  subscribe(handler: (job: ScanJobPayload) => Promise<void>): void {
    this.handlers.push(handler);
  }
}

/**
 * Azure Service Bus Queue Adapter for multi-replica cloud worker deployment.
 */
export class AzureServiceBusJobQueue implements JobQueueAdapter {
  private client: ServiceBusClient;
  private queueName: string;

  constructor(connectionString: string, queueName: string) {
    this.client = new ServiceBusClient(connectionString);
    this.queueName = queueName;
  }

  async enqueue(job: ScanJobPayload): Promise<void> {
    const sender = this.client.createSender(this.queueName);
    await sender.sendMessages({ body: job, contentType: 'application/json' });
    await sender.close();
  }

  subscribe(handler: (job: ScanJobPayload) => Promise<void>): void {
    const receiver = this.client.createReceiver(this.queueName);
    receiver.subscribe({
      processMessage: async (msg) => {
        await handler(msg.body as ScanJobPayload);
      },
      processError: async (args) => {
        console.error('[ServiceBus Error]', args.error.message);
      },
    });
  }
}
