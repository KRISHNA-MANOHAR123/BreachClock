import { classifyCell, type PiiDataType } from '../detectors/index.ts';
import {
  DeterministicRng,
  generateInvalidVerhoeff12Digit,
  generateSyntheticAadhaarFormat,
  generateSyntheticBankAccount,
  generateSyntheticIfsc,
  generateSyntheticMobile,
  generateSyntheticPan,
  SYNTHETIC_DATA_NOTICE,
} from './generator.ts';

export interface LabelledCellSample {
  id: string;
  header: string;
  allHeaders: string[];
  value: string;
  expectedType: PiiDataType | null;
  note: string;
}

export interface PerTypeMetric {
  dataType: PiiDataType;
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  precision: number;
  recall: number;
  f1: number;
}

export interface BenchmarkReport {
  notice: string;
  totalSamples: number;
  positiveSamples: number;
  trickyNegativeSamples: number;
  durationMs: number;
  metrics: PerTypeMetric[];
}

const ALL_TYPES: readonly PiiDataType[] = [
  'AADHAAR_FORMAT',
  'PAN',
  'INDIAN_MOBILE',
  'EMAIL',
  'IFSC',
  'BANK_ACCOUNT',
  'UPI_ID',
  'DOB',
];

export function buildLabelledBenchmarkDataset(
  perTypeCount: number = 40,
  seed: number = 20270513
): LabelledCellSample[] {
  const rng = new DeterministicRng(seed);
  const samples: LabelledCellSample[] = [];
  const standardHeaders = [
    'aadhaar_uid',
    'pan_no',
    'mobile_phone',
    'email_id',
    'ifsc_code',
    'bank_account_no',
    'upi_vpa',
    'date_of_birth',
  ];

  for (let i = 0; i < perTypeCount; i++) {
    samples.push({
      id: `pos-aadhaar-${i}`,
      header: i % 3 === 0 ? 'kyc_col' : 'aadhaar_uid',
      allHeaders: standardHeaders,
      value: generateSyntheticAadhaarFormat(rng),
      expectedType: 'AADHAAR_FORMAT',
      note: 'Valid 12-digit Verhoeff Aadhaar-format',
    });
    samples.push({
      id: `pos-pan-${i}`,
      header: i % 3 === 0 ? 'doc_num' : 'pan_no',
      allHeaders: standardHeaders,
      value: generateSyntheticPan(rng),
      expectedType: 'PAN',
      note: 'Valid 10-char PAN with valid 4th holder code',
    });
    samples.push({
      id: `pos-mob-${i}`,
      header: i % 3 === 0 ? 'misc_contact' : 'mobile_phone',
      allHeaders: standardHeaders,
      value: generateSyntheticMobile(rng, i % 2 === 0),
      expectedType: 'INDIAN_MOBILE',
      note: 'Valid Indian 10-digit mobile starting 6-9',
    });
    samples.push({
      id: `pos-email-${i}`,
      header: 'email_id',
      allHeaders: standardHeaders,
      value: `synthetic.user${i}@fake-salon.invalid`,
      expectedType: 'EMAIL',
      note: 'Valid email address',
    });
    samples.push({
      id: `pos-ifsc-${i}`,
      header: 'ifsc_code',
      allHeaders: standardHeaders,
      value: generateSyntheticIfsc(rng),
      expectedType: 'IFSC',
      note: 'Valid 11-char IFSC with 0 at 5th char',
    });
    samples.push({
      id: `pos-bank-${i}`,
      header: 'bank_account_no',
      allHeaders: standardHeaders,
      value: generateSyntheticBankAccount(rng),
      expectedType: 'BANK_ACCOUNT',
      note: '9-18 digit bank account with account header context',
    });
    samples.push({
      id: `pos-upi-${i}`,
      header: 'upi_vpa',
      allHeaders: standardHeaders,
      value: `demo.customer${i}@okhdfcbank`,
      expectedType: 'UPI_ID',
      note: 'Valid UPI handle without TLD dot',
    });
    samples.push({
      id: `pos-dob-${i}`,
      header: 'date_of_birth',
      allHeaders: standardHeaders,
      value: `${String(rng.int(1, 28)).padStart(2, '0')}/${String(rng.int(1, 12)).padStart(2, '0')}/${rng.int(1965, 2004)}`,
      expectedType: 'DOB',
      note: 'Valid birth date with DOB header context',
    });

    samples.push({
      id: `neg-bad-verhoeff-${i}`,
      header: 'aadhaar_uid',
      allHeaders: standardHeaders,
      value: generateInvalidVerhoeff12Digit(rng),
      expectedType: null,
      note: '12-digit number failing Verhoeff checksum',
    });
    samples.push({
      id: `neg-order-12digit-${i}`,
      header: 'order_id',
      allHeaders: ['order_id', 'sku_code', 'invoice_date'],
      value: `${rng.int(2000, 9999)}${rng.int(1000, 9999)}${rng.int(1000, 9999)}`,
      expectedType: null,
      note: 'Random 12-digit order number in order_id column',
    });
    samples.push({
      id: `neg-uncontextual-digits-${i}`,
      header: 'shipment_tracking',
      allHeaders: ['shipment_tracking', 'warehouse_bin'],
      value: `${rng.int(1000000, 9999999)}${rng.int(1000000, 9999999)}`,
      expectedType: null,
      note: '14-digit tracking code without bank account header context',
    });
    samples.push({
      id: `neg-invoice-date-${i}`,
      header: 'invoice_date',
      allHeaders: ['order_id', 'invoice_date'],
      value: '19/11/2025',
      expectedType: null,
      note: 'Calendar date in non-DOB invoice_date column',
    });
    samples.push({
      id: `neg-invalid-pan-holder-${i}`,
      header: 'pan_no',
      allHeaders: standardHeaders,
      value: `ABCZA${rng.int(1000, 9999)}K`,
      expectedType: null,
      note: '10-char alphanumeric with invalid 4th PAN holder letter Z',
    });
    samples.push({
      id: `neg-invalid-ifsc-letterO-${i}`,
      header: 'ifsc_code',
      allHeaders: standardHeaders,
      value: `HDFCO${rng.int(100000, 999999)}`,
      expectedType: null,
      note: 'IFSC lookalike with letter O instead of digit 0 at position 5',
    });
  }
  return samples;
}

export function evaluateDetectorBenchmark(
  perTypeCount: number = 40,
  seed: number = 20270513
): BenchmarkReport {
  const dataset = buildLabelledBenchmarkDataset(perTypeCount, seed);
  const start = performance.now();
  const counts = new Map<PiiDataType, { tp: number; fp: number; fn: number }>();
  for (const t of ALL_TYPES) {
    counts.set(t, { tp: 0, fp: 0, fn: 0 });
  }
  for (const sample of dataset) {
    const pred = classifyCell(sample.value, sample.header, sample.allHeaders, 'bench-salt');
    const predType = pred?.dataType ?? null;
    if (sample.expectedType && predType === sample.expectedType) {
      counts.get(sample.expectedType)!.tp += 1;
    } else {
      if (sample.expectedType) {
        counts.get(sample.expectedType)!.fn += 1;
      }
      if (predType) {
        counts.get(predType)!.fp += 1;
      }
    }
  }
  const durationMs = Number((performance.now() - start).toFixed(2));
  const metrics: PerTypeMetric[] = ALL_TYPES.map((dataType) => {
    const { tp, fp, fn } = counts.get(dataType)!;
    const precision = tp + fp === 0 ? 1 : Number((tp / (tp + fp)).toFixed(4));
    const recall = tp + fn === 0 ? 1 : Number((tp / (tp + fn)).toFixed(4));
    const f1 =
      precision + recall === 0 ? 0 : Number(((2 * precision * recall) / (precision + recall)).toFixed(4));
    return {
      dataType,
      truePositives: tp,
      falsePositives: fp,
      falseNegatives: fn,
      precision,
      recall,
      f1,
    };
  });
  const positiveSamples = dataset.filter((d) => d.expectedType !== null).length;
  return {
    notice: SYNTHETIC_DATA_NOTICE,
    totalSamples: dataset.length,
    positiveSamples,
    trickyNegativeSamples: dataset.length - positiveSamples,
    durationMs,
    metrics,
  };
}
