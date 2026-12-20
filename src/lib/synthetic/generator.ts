import AdmZip from 'adm-zip';
import { computeVerhoeffCheckDigit } from '../detectors/index.ts';

export const SYNTHETIC_DATA_NOTICE =
  'SYNTHETIC TEST DATA ONLY — ALL NAMES, ADDRESSES, AND IDENTIFIERS ARE ARTIFICIALLY GENERATED FOR OFFLINE TESTING. DO NOT PUBLISH.';

export class DeterministicRng {
  private state: number;

  constructor(seed: number = 20270513) {
    this.state = seed >>> 0;
  }

  next(): number {
    let x = this.state;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.state = x >>> 0;
    return this.state / 0x100000000;
  }

  int(min: number, max: number): number {
    return Math.floor(this.next() * (max - min + 1)) + min;
  }

  pick<T>(arr: readonly T[]): T {
    return arr[Math.floor(this.next() * arr.length)];
  }
}

const FAKE_FIRST_NAMES = [
  'Aarav',
  'Diya',
  'Rohan',
  'Ananya',
  'Vikram',
  'Meera',
  'Karthik',
  'Sneha',
  'Arjun',
  'Kavya',
  'Siddharth',
  'Pooja',
] as const;

const FAKE_LAST_NAMES = [
  'FakeSample',
  'DemoRecord',
  'SyntheticTest',
  'MockCustomer',
  'TestOnly',
  'SandboxUser',
] as const;

const BANK_PREFIXES = ['HDFC', 'ICIC', 'SBIN', 'UTIB', 'KKBK', 'PUNB', 'CNRB', 'BARB'] as const;
const UPI_HANDLES = ['okicici', 'okhdfcbank', 'oksbi', 'ybl', 'paytm', 'ibl', 'axl'] as const;
const PAN_HOLDERS = ['P', 'C', 'H', 'F', 'T'] as const;

export function generateSyntheticAadhaarFormat(rng: DeterministicRng): string {
  const first = String(rng.int(2, 9));
  let middle = '';
  for (let i = 0; i < 10; i++) middle += String(rng.int(0, 9));
  const prefix11 = first + middle;
  const check = computeVerhoeffCheckDigit(prefix11);
  const full = prefix11 + check;
  return `${full.slice(0, 4)} ${full.slice(4, 8)} ${full.slice(8, 12)}`;
}

export function generateInvalidVerhoeff12Digit(rng: DeterministicRng): string {
  const valid = generateSyntheticAadhaarFormat(rng).replace(/\s/g, '');
  const lastDigit = Number(valid[11]);
  const badLast = String((lastDigit + 1) % 10);
  return valid.slice(0, 11) + badLast;
}

export function generateSyntheticPan(rng: DeterministicRng, holderOverride?: string): string {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const l1 = letters[rng.int(0, 25)];
  const l2 = letters[rng.int(0, 25)];
  const l3 = letters[rng.int(0, 25)];
  const holder = holderOverride ?? rng.pick(PAN_HOLDERS);
  const l5 = letters[rng.int(0, 25)];
  const digits = String(rng.int(1000, 9999));
  const last = letters[rng.int(0, 25)];
  return `${l1}${l2}${l3}${holder}${l5}${digits}${last}`;
}

export function generateSyntheticMobile(rng: DeterministicRng, formatted = true): string {
  const first = String(rng.int(6, 9));
  let rest = '';
  for (let i = 0; i < 9; i++) rest += String(rng.int(0, 9));
  return formatted ? `+91 ${first}${rest}` : `${first}${rest}`;
}

export function generateSyntheticIfsc(rng: DeterministicRng): string {
  const bank = rng.pick(BANK_PREFIXES);
  const branch = String(rng.int(100000, 999999));
  return `${bank}0${branch}`;
}

export function generateSyntheticBankAccount(rng: DeterministicRng): string {
  const len = rng.int(11, 16);
  let acc = String(rng.int(1, 9));
  for (let i = 1; i < len; i++) acc += String(rng.int(0, 9));
  return acc;
}

export interface SyntheticCustomerRecord {
  customerId: string;
  fullName: string;
  mobile: string;
  email: string;
  dob: string;
  pan: string;
  aadhaarKyc: string;
  upiId: string;
  orderNumber: string;
  address: string;
}

export function generateSalonCustomers(
  count: number = 60,
  seed: number = 20270513
): SyntheticCustomerRecord[] {
  const rng = new DeterministicRng(seed);
  const records: SyntheticCustomerRecord[] = [];
  for (let i = 1; i <= count; i++) {
    const first = rng.pick(FAKE_FIRST_NAMES);
    const last = rng.pick(FAKE_LAST_NAMES);
    const handleBase = `${first.toLowerCase()}.${last.toLowerCase()}${i}`;
    const day = String(rng.int(1, 28)).padStart(2, '0');
    const month = String(rng.int(1, 12)).padStart(2, '0');
    const year = String(rng.int(1975, 2003));
    records.push({
      customerId: `SYNTH-CUST-${String(i).padStart(4, '0')}`,
      fullName: `${first} ${last}`,
      mobile: generateSyntheticMobile(rng, i % 2 === 0),
      email: `${handleBase}@synthetic-demo.invalid`,
      dob: `${day}/${month}/${year}`,
      pan: generateSyntheticPan(rng, 'P'),
      aadhaarKyc: generateSyntheticAadhaarFormat(rng),
      upiId: `${handleBase}@${rng.pick(UPI_HANDLES)}`,
      orderNumber: `481920${String(100000 + i)}`,
      address: `Plot ${i}, Fake Demo Colony, Synthetic Nagar 000000`,
    });
  }
  return records;
}

export function buildSalonCustomersCsv(count: number = 60, seed: number = 20270513): string {
  const records = generateSalonCustomers(count, seed);
  const headers = [
    'customer_id',
    'customer_name',
    'phone_mobile',
    'email_address',
    'date_of_birth',
    'pan_card',
    'aadhaar_uid',
    'upi_id',
    'order_invoice_no',
    'synthetic_address',
  ];
  const lines = [headers.join(',')];
  for (const r of records) {
    lines.push(
      [
        r.customerId,
        `"${r.fullName}"`,
        r.mobile,
        r.email,
        r.dob,
        r.pan,
        r.aadhaarKyc,
        r.upiId,
        r.orderNumber,
        `"${r.address}"`,
      ].join(',')
    );
  }
  return lines.join('\n');
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function buildVendorPayoutsXlsxBuffer(count: number = 25, seed: number = 90901): Buffer {
  const rng = new DeterministicRng(seed);
  const headers = [
    'vendor_code',
    'vendor_name',
    'contact_phone',
    'vendor_email',
    'company_pan',
    'bank_account_number',
    'ifsc_code',
    'payout_upi',
  ];
  const rows: string[][] = [headers];
  for (let i = 1; i <= count; i++) {
    const first = rng.pick(FAKE_FIRST_NAMES);
    const slug = `vendor${i}.${first.toLowerCase()}`;
    rows.push([
      `SYNTH-VND-${100 + i}`,
      `${first} FakeSupplies Demo LLP`,
      generateSyntheticMobile(rng, true),
      `${slug}@vendor-synthetic.invalid`,
      generateSyntheticPan(rng, 'F'),
      generateSyntheticBankAccount(rng),
      generateSyntheticIfsc(rng),
      `${slug}@${rng.pick(UPI_HANDLES)}`,
    ]);
  }
  const colLetter = (idx: number) => String.fromCharCode(65 + idx);
  const sheetRowsXml = rows
    .map((row, rIdx) => {
      const cells = row
        .map(
          (val, cIdx) =>
            `<c r="${colLetter(cIdx)}${rIdx + 1}" t="inlineStr"><is><t>${escapeXml(val)}</t></is></c>`
        )
        .join('');
      return `<row r="${rIdx + 1}">${cells}</row>`;
    })
    .join('');

  const zip = new AdmZip();
  zip.addFile(
    '[Content_Types].xml',
    Buffer.from(
      `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`
    )
  );
  zip.addFile(
    '_rels/.rels',
    Buffer.from(
      `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`
    )
  );
  zip.addFile(
    'xl/workbook.xml',
    Buffer.from(
      `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="VendorPayouts" sheetId="1" r:id="rId1"/></sheets></workbook>`
    )
  );
  zip.addFile(
    'xl/_rels/workbook.xml.rels',
    Buffer.from(
      `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`
    )
  );
  zip.addFile(
    'xl/worksheets/sheet1.xml',
    Buffer.from(
      `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRowsXml}</sheetData></worksheet>`
    )
  );
  return zip.toBuffer();
}

export function buildStaffKycDocxBuffer(seed: number = 77711): Buffer {
  const rng = new DeterministicRng(seed);
  const paragraphs = [
    SYNTHETIC_DATA_NOTICE,
    `Staff Onboarding Note 1: Stylist Meera FakeSample, phone ${generateSyntheticMobile(rng, true)}, email meera.fake@salon-demo.invalid, DOB: 14/08/1996, PAN ${generateSyntheticPan(rng, 'P')}, Aadhaar KYC ${generateSyntheticAadhaarFormat(rng)}.`,
    `Payroll Bank Details: Bank Account 409182736451, IFSC ${generateSyntheticIfsc(rng)}, UPI meera.demo@okicici.`,
    `Non-PII Equipment Serial: Order tracking 192837465019 and invoice date 12/11/2026.`,
  ];
  const bodyXml = paragraphs
    .map((p) => `<w:p><w:r><w:t>${escapeXml(p)}</w:t></w:r></w:p>`)
    .join('');

  const zip = new AdmZip();
  zip.addFile(
    '[Content_Types].xml',
    Buffer.from(
      `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`
    )
  );
  zip.addFile(
    '_rels/.rels',
    Buffer.from(
      `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`
    )
  );
  zip.addFile(
    'word/document.xml',
    Buffer.from(
      `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${bodyXml}</w:body></w:document>`
    )
  );
  return zip.toBuffer();
}
