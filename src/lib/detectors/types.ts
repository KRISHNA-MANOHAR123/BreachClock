export type PiiDataType =
  | 'AADHAAR_FORMAT'
  | 'PAN'
  | 'INDIAN_MOBILE'
  | 'EMAIL'
  | 'IFSC'
  | 'BANK_ACCOUNT'
  | 'UPI_ID'
  | 'DOB';

export type ConfidenceLevel = 'HIGH' | 'MEDIUM' | 'LOW';
export type SensitivityLevel = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';

export interface DetectorFinding {
  dataType: PiiDataType;
  sensitivity: SensitivityLevel;
  count: number;
  uniqueCount: number;
  location: string;
  maskedSample: string;
  dedupHashes: string[];
  confidence: ConfidenceLevel;
  reason: string;
}

export interface TableInput {
  headers: string[];
  rows: string[][];
  sheetOrFile?: string;
  maxSampleRows?: number;
}

export interface ScanResult {
  findings: DetectorFinding[];
  coveragePct: number;
  unitsScanned: number;
  totalUnits: number;
}

export interface CellClassification {
  dataType: PiiDataType;
  confidence: ConfidenceLevel;
  reason: string;
  maskedSample: string;
  dedupHash: string;
}
