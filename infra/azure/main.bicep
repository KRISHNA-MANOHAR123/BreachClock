@description('Azure region for BreachClock resources')
param location string = resourceGroup().location

@description('Globally unique base name prefix')
param appName string

@description('Container image tag for BreachClock')
param containerImage string

@secure()
@description('PostgreSQL connection string (sslmode=require)')
param databaseUrl string

@secure()
@description('JWT signing secret (minimum 32 random bytes)')
param jwtSecret string

@secure()
@description('AES-256-GCM master encryption key (64 hex chars)')
param masterEncryptionKeyHex string

@secure()
@description('HMAC deduplication pepper (minimum 32 random bytes)')
param dedupPepper string

@description('Comma-separated allowed CORS origins')
param corsOrigins string = ''

resource logAnalytics 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: '${appName}-logs'
  location: location
  properties: {
    sku: {
      name: 'PerGB2018'
    }
    retentionInDays: 30
  }
}

resource keyVault 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: '${appName}-kv'
  location: location
  properties: {
    tenantId: subscription().tenantId
    enableRbacAuthorization: true
    enableSoftDelete: true
    enablePurgeProtection: true
    sku: {
      family: 'A'
      name: 'standard'
    }
  }
}

resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: replace('${appName}stg', '-', '')
  location: location
  sku: {
    name: 'Standard_LRS'
  }
  kind: 'StorageV2'
  properties: {
    allowBlobPublicAccess: false
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
  }
}

resource containerEnv 'Microsoft.App/managedEnvironments@2024-03-01' = {
  name: '${appName}-env'
  location: location
  properties: {
    appLogsConfiguration: {
      destination: 'log-analytics'
      logAnalyticsConfiguration: {
        customerId: logAnalytics.properties.customerId
        sharedKey: logAnalytics.listKeys().primarySharedKey
      }
    }
  }
}

resource app 'Microsoft.App/containerApps@2024-03-01' = {
  name: '${appName}-app'
  location: location
  identity: {
    type: 'SystemAssigned'
  }
  properties: {
    managedEnvironmentId: containerEnv.id
    configuration: {
      ingress: {
        external: true
        targetPort: 3000
        transport: 'http'
        allowInsecure: false
      }
      secrets: [
        { name: 'database-url', value: databaseUrl }
        { name: 'jwt-secret', value: jwtSecret }
        { name: 'master-key-hex', value: masterEncryptionKeyHex }
        { name: 'dedup-pepper', value: dedupPepper }
      ]
    }
    template: {
      containers: [
        {
          name: 'breachclock'
          image: containerImage
          resources: {
            cpu: json('0.5')
            memory: '1Gi'
          }
          env: [
            { name: 'NODE_ENV', value: 'production' }
            { name: 'PORT', value: '3000' }
            { name: 'DEMO_MODE', value: 'false' }
            { name: 'TRUST_PROXY', value: '1' }
            { name: 'CORS_ORIGINS', value: corsOrigins }
            { name: 'DATABASE_URL', secretRef: 'database-url' }
            { name: 'JWT_SECRET', secretRef: 'jwt-secret' }
            { name: 'MASTER_ENCRYPTION_KEY_HEX', secretRef: 'master-key-hex' }
            { name: 'DEDUP_PEPPER', secretRef: 'dedup-pepper' }
          ]
          probes: [
            {
              type: 'Readiness'
              httpGet: {
                path: '/api/health'
                port: 3000
              }
              initialDelaySeconds: 10
              periodSeconds: 15
            }
          ]
        }
      ]
      scale: {
        minReplicas: 1
        maxReplicas: 5
      }
    }
  }
}

// Note: Grant the Container App system-assigned managed identity
// "Key Vault Secrets User" (4633458b-17de-408a-b874-0445c86b69e6) and
// "Storage Blob Data Contributor" (ba92f5b4-2d11-453d-a403-e96b0029c9fe)
// scoped to the Key Vault and Storage Account resources above before enabling
// Managed Identity access in production.

output appUrl string = 'https://${app.properties.configuration.ingress.fqdn}'
output principalId string = app.identity.principalId
