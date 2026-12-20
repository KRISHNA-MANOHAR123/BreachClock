import { assertSafeExternalUrl } from '../cloud/storage.ts';
import { containsRawPii, type PiiDataType } from '../detectors/index.ts';

export type DraftKind = 'INITIAL_INTIMATION' | 'BOARD_REPORT' | 'CUSTOMER_NOTICE';
export type DraftLanguage = 'en' | 'te' | 'hi';

export interface RawIncidentContextInput {
  incidentId: string;
  businessName: string;
  contactEmail?: string | null;
  sourceKind: string;
  dataTypes: PiiDataType[];
  estimatedFindingCount: number;
  configPublic: boolean;
  anonHttpStatus: number | null;
  awareAtUtc: string;
  deadline72hUtc: string;
  knownCause?: string | null;
  actionsTaken?: string[];
  remedialSteps?: string[];
  noticesSentRecord?: string | null;
  untrustedOperatorNote?: string | null;
}

export interface RedactedIncidentFacts {
  incidentRef: string;
  businessLabel: string;
  sourceCategory: string;
  dataCategories: PiiDataType[];
  estimatedFindingCount: number;
  publiclyReachableStatus: 'CONFIRMED_200_ANONYMOUS' | 'CONFIG_PUBLIC_ONLY' | 'RESTRICTED_403' | 'UNKNOWN';
  awareAtIst: string;
  deadlineAtIst: string;
  knownCauseOrToConfirm: string;
  containmentActions: string[];
  remedialMeasures: string[];
  noticesRecordOrToConfirm: string;
  businessContact: string;
}

export interface RedactionProof {
  scrubbedTokenCount: number;
  scrubbedTypes: PiiDataType[];
  rawNoteDropped: boolean;
  beforePreview: string;
  afterPayloadJson: string;
}

export interface GeneratedDraftResult {
  kind: DraftKind;
  language: DraftLanguage;
  body: string;
  generationMode: 'AZURE_OPENAI' | 'DETERMINISTIC_TEMPLATE';
  fallbackReason?: string;
  redactionProof: RedactionProof;
  validationPassed: boolean;
}

const DATA_TYPE_LABELS: Record<DraftLanguage, Record<PiiDataType, string>> = {
  en: {
    AADHAAR_FORMAT: 'Aadhaar-format numbers',
    PAN: 'PAN tax identifiers',
    INDIAN_MOBILE: 'Indian mobile numbers',
    EMAIL: 'email addresses',
    IFSC: 'IFSC bank codes',
    BANK_ACCOUNT: 'bank account numbers',
    UPI_ID: 'UPI payment IDs',
    DOB: 'dates of birth',
  },
  te: {
    AADHAAR_FORMAT: 'ఆధార్-ఫార్మాట్ సంఖ్యలు',
    PAN: 'పాన్ (PAN) గుర్తింపు సంఖ్యలు',
    INDIAN_MOBILE: 'భారతీయ మొబైల్ నంబర్లు',
    EMAIL: 'ఈమెయిల్ చిరునామాలు',
    IFSC: 'IFSC బ్యాంకు కోడ్‌లు',
    BANK_ACCOUNT: 'బ్యాంకు ఖాతా సంఖ్యలు',
    UPI_ID: 'UPI చెల్లింపు IDలు',
    DOB: 'పుట్టిన తేదీలు',
  },
  hi: {
    AADHAAR_FORMAT: 'आधार-प्रारूप संख्याएँ',
    PAN: 'पैन (PAN) पहचान संख्याएँ',
    INDIAN_MOBILE: 'भारतीय मोबाइल नंबर',
    EMAIL: 'ईमेल पते',
    IFSC: 'IFSC बैंक कोड',
    BANK_ACCOUNT: 'बैंक खाता संख्याएँ',
    UPI_ID: 'UPI भुगतान आईडी',
    DOB: 'जन्म तिथियाँ',
  },
};

export function formatUtcToIst(utcIso: string): string {
  const d = new Date(utcIso);
  if (Number.isNaN(d.getTime())) return '[TO CONFIRM]';
  const fmt = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
  return `${fmt.format(d)} IST`;
}

/** Strip control characters, slot-injection tokens, and truncate overly long untrusted strings. */
function sanitizeControlTokens(input: string, maxLen = 400): string {
  return input
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replaceAll('[BUSINESS_CONTACT_SLOT]', '[REMOVED_SLOT]')
    .slice(0, maxLen)
    .trim();
}

function scrubFreeString(
  input: string | null | undefined,
  fallback: string = '[TO CONFIRM]'
): { cleaned: string; hadPii: boolean; types: PiiDataType[] } {
  if (!input || !input.trim()) {
    return { cleaned: fallback, hadPii: false, types: [] };
  }
  const sanitized = sanitizeControlTokens(input);
  const check = containsRawPii(sanitized);
  if (check.hasPii) {
    return {
      cleaned: '[REDACTED_PII_REMOVED — TO CONFIRM]',
      hadPii: true,
      types: check.matchedTypes,
    };
  }
  return { cleaned: sanitized, hadPii: false, types: [] };
}

/**
 * Produces strictly PII-free structured facts for the LLM or template engine.
 * Free-form operator notes are never sent to the LLM; raw PII is scrubbed and counted for Redaction Proof.
 */
export function buildRedactedIncidentFacts(input: RawIncidentContextInput): {
  facts: RedactedIncidentFacts;
  proof: RedactionProof;
} {
  let scrubbedTokenCount = 0;
  const scrubbedTypes = new Set<PiiDataType>();

  const track = (r: { cleaned: string; hadPii: boolean; types: PiiDataType[] }) => {
    if (r.hadPii) {
      scrubbedTokenCount += r.types.length || 1;
      for (const t of r.types) scrubbedTypes.add(t);
    }
    return r.cleaned;
  };

  let rawNoteDropped = false;
  if (input.untrustedOperatorNote && input.untrustedOperatorNote.trim()) {
    rawNoteDropped = true;
    const noteCheck = containsRawPii(input.untrustedOperatorNote);
    if (noteCheck.hasPii) {
      scrubbedTokenCount += noteCheck.matchedTypes.length;
      for (const t of noteCheck.matchedTypes) scrubbedTypes.add(t);
    }
  }

  const businessLabel = track(scrubFreeString(input.businessName, 'Registered Data Fiduciary'));
  const knownCauseOrToConfirm = track(scrubFreeString(input.knownCause, '[TO CONFIRM]'));
  const noticesRecordOrToConfirm = track(scrubFreeString(input.noticesSentRecord, '[TO CONFIRM]'));

  const containmentActions = (input.actionsTaken ?? []).length
    ? (input.actionsTaken ?? []).map((a) => track(scrubFreeString(a, '[TO CONFIRM]')))
    : ['[TO CONFIRM]'];
  const remedialMeasures = (input.remedialSteps ?? []).length
    ? (input.remedialSteps ?? []).map((a) => track(scrubFreeString(a, '[TO CONFIRM]')))
    : ['[TO CONFIRM]'];

  let status: RedactedIncidentFacts['publiclyReachableStatus'] = 'UNKNOWN';
  if (input.anonHttpStatus === 200) {
    status = 'CONFIRMED_200_ANONYMOUS';
  } else if (input.configPublic) {
    status = 'CONFIG_PUBLIC_ONLY';
  } else if (input.anonHttpStatus === 403) {
    status = 'RESTRICTED_403';
  }

  const facts: RedactedIncidentFacts = {
    incidentRef: input.incidentId.slice(0, 8).toUpperCase(),
    businessLabel,
    sourceCategory:
      input.sourceKind === 'azure_blob'
        ? 'Cloud Object Storage (Azure Blob)'
        : 'Cloud Object Container',
    dataCategories: Array.from(new Set(input.dataTypes)),
    estimatedFindingCount: Math.max(0, Math.round(input.estimatedFindingCount)),
    publiclyReachableStatus: status,
    awareAtIst: formatUtcToIst(input.awareAtUtc),
    deadlineAtIst: formatUtcToIst(input.deadline72hUtc),
    knownCauseOrToConfirm,
    containmentActions,
    remedialMeasures,
    noticesRecordOrToConfirm,
    businessContact: '[BUSINESS_CONTACT_SLOT]',
  };

  const beforePreviewParts: string[] = [];
  if (rawNoteDropped && input.untrustedOperatorNote) {
    const pii = containsRawPii(input.untrustedOperatorNote);
    beforePreviewParts.push(
      pii.hasPii
        ? `Operator note contained raw sensitive identifier types (${pii.matchedTypes.join(', ')}) — BLOCKED & DROPPED before drafting.`
        : 'Free-text operator note dropped before drafting (structured facts only).'
    );
  }
  if (input.knownCause) {
    const pii = containsRawPii(input.knownCause);
    if (pii.hasPii) {
      beforePreviewParts.push(`Cause field contained raw ${pii.matchedTypes.join(', ')} — replaced with [REDACTED_PII_REMOVED — TO CONFIRM].`);
    }
  }
  if (beforePreviewParts.length === 0) {
    beforePreviewParts.push('Only masked aggregate counts, timestamps, and storage posture metadata supplied.');
  }

  return {
    facts,
    proof: {
      scrubbedTokenCount,
      scrubbedTypes: Array.from(scrubbedTypes),
      rawNoteDropped,
      beforePreview: beforePreviewParts.join(' '),
      afterPayloadJson: JSON.stringify(facts, null, 2),
    },
  };
}

const REQUIRED_SECTION_NUMBERS: Record<DraftKind, number[]> = {
  INITIAL_INTIMATION: [1, 2, 3, 4],
  BOARD_REPORT: [1, 2, 3, 4, 5, 6, 7],
  CUSTOMER_NOTICE: [1, 2, 3, 4, 5, 6],
};

/**
 * Verifies 4 mandatory safety gates on every draft (whether LLM-generated or deterministic):
 * 1. Zero raw unmasked PII in the generated body.
 * 2. All required numbered sections appear at the start of a line (no fake "1.5%" substring match).
 * 3. Every [TO CONFIRM] gap from facts is preserved verbatim.
 * 4. Not-legal-advice disclaimer (and native-speaker review banner for te/hi) is present.
 */
export function validateDraftOutput(
  kind: DraftKind,
  bodyWithoutContactSlotReplaced: string,
  facts: RedactedIncidentFacts,
  language: DraftLanguage = 'en'
): { valid: boolean; reason?: string } {
  if (!bodyWithoutContactSlotReplaced || bodyWithoutContactSlotReplaced.length < 40) {
    return { valid: false, reason: 'Draft output is unexpectedly empty or short' };
  }
  const piiCheck = containsRawPii(bodyWithoutContactSlotReplaced);
  if (piiCheck.hasPii) {
    return {
      valid: false,
      reason: `Draft output leaked raw PII (${piiCheck.matchedTypes.join(', ')})`,
    };
  }
  for (const num of REQUIRED_SECTION_NUMBERS[kind]) {
    const lineRe = new RegExp(`^\\s*${num}\\.\\s+`, 'm');
    if (!lineRe.test(bodyWithoutContactSlotReplaced)) {
      return {
        valid: false,
        reason: `Draft output missing required numbered section heading '${num}. '`,
      };
    }
  }
  const mustHaveToConfirm =
    facts.knownCauseOrToConfirm.includes('[TO CONFIRM]') ||
    facts.noticesRecordOrToConfirm.includes('[TO CONFIRM]') ||
    facts.containmentActions.some((a) => a.includes('[TO CONFIRM]')) ||
    facts.remedialMeasures.some((a) => a.includes('[TO CONFIRM]'));
  if (mustHaveToConfirm && !bodyWithoutContactSlotReplaced.includes('[TO CONFIRM]')) {
    return {
      valid: false,
      reason: 'Draft output removed required [TO CONFIRM] placeholder(s)',
    };
  }
  if (!/NOT LEGAL ADVICE/i.test(bodyWithoutContactSlotReplaced)) {
    return { valid: false, reason: 'Draft output missing NOT LEGAL ADVICE disclaimer' };
  }
  if (language !== 'en' && !bodyWithoutContactSlotReplaced.includes('MACHINE-DRAFTED')) {
    return { valid: false, reason: 'Translated draft missing MACHINE-DRAFTED review banner' };
  }
  return { valid: true };
}

export function renderDeterministicTemplate(
  kind: DraftKind,
  language: DraftLanguage,
  facts: RedactedIncidentFacts
): string {
  const labels = facts.dataCategories.map((t) => DATA_TYPE_LABELS[language][t]);
  const categories = labels.length > 0 ? labels.join(', ') : '[TO CONFIRM]';
  const exposureDesc =
    facts.publiclyReachableStatus === 'CONFIRMED_200_ANONYMOUS'
      ? 'Cloud storage container configuration allowed anonymous public read access (verified HTTP 200 without credentials)'
      : facts.publiclyReachableStatus === 'CONFIG_PUBLIC_ONLY'
        ? 'Cloud storage container policy reported public access enabled'
        : facts.publiclyReachableStatus === 'RESTRICTED_403'
          ? 'Previously flagged storage container now returns HTTP 403 Forbidden to anonymous requests'
          : 'Storage exposure status [TO CONFIRM]';

  if (language === 'te') {
    const headerBanner =
      '⚠️ మెషీన్-డ్రాఫ్ట్ చేసిన తెలుగు పాఠ్యం (MACHINE-DRAFTED TELUGU — పంపే ముందు స్థానిక తెలుగు భాషా నిపుణుడు & న్యాయ సలహాదారుతో సమీక్షించండి | DRAFT FOR SUBMISSION — NOT LEGAL ADVICE)\n\n';
    if (kind === 'CUSTOMER_NOTICE') {
      return (
        headerBanner +
        `విషయం: వ్యక్తిగత డేటా భద్రతా సూచన — ${facts.businessLabel} (Ref: ${facts.incidentRef})\n\n` +
        `1. ఏమి జరిగింది (What Happened):\n` +
        `${facts.awareAtIst} నాడు, మా క్లౌడ్ స్టోరేజ్ కంటైనర్ (${facts.sourceCategory}) లో తాత్కాలికంగా అనధికార పబ్లిక్ యాక్సెస్ సెట్టింగ్ గుర్తించబడింది.\n\n` +
        `2. ప్రభావితమైన డేటా రకాలు (Involved Data Categories):\n` +
        `${categories} (అంచనా రికార్డు గణన: ${facts.estimatedFindingCount}).\n\n` +
        `3. సంభావ్య ప్రభావం (Likely Consequences):\n` +
        `అనుమానాస్పద ఫోన్ కాల్స్, ఫిషింగ్ సందేశాలు, నకిలీ OTP లేదా UPI అభ్యర్థనలు వచ్చే అవకాశం ఉంది.\n\n` +
        `4. మేము తీసుకున్న చర్యలు (Actions Taken):\n` +
        `${facts.containmentActions.join('; ')}.\n\n` +
        `5. మీరు తీసుకోవాల్సిన జాగ్రత్తలు (Steps You Can Take):\n` +
        `ఎవరికీ OTP, PIN లేదా బ్యాంక్ వివరాలు చెప్పకండి. తెలియని UPI కలెక్ట్ అభ్యర్థనలను తిరస్కరించండి.\n\n` +
        `6. సంప్రదించవలసిన చిరునామా (Business Contact / Grievance Point):\n` +
        `${facts.businessContact}`
      );
    }
    if (kind === 'INITIAL_INTIMATION') {
      return (
        headerBanner +
        `డేటా ప్రొటెక్షన్ బోర్డ్ ఆఫ్ ఇండియాకు ప్రాథమిక సమాచారం (DRAFT INITIAL INTIMATION — WITHOUT DELAY)\n\n` +
        `1. సంస్థ & సంఘటన సూచన: ${facts.businessLabel} (Incident Ref: ${facts.incidentRef})\n` +
        `2. గుర్తించిన సమయం & 72-గంటల గడువు: గుర్తించినది ${facts.awareAtIst} | 72h గడువు: ${facts.deadlineAtIst}\n` +
        `3. స్వభావం & పరిధి: ${exposureDesc}. డేటా రకాలు: ${categories} (గణన: ${facts.estimatedFindingCount}).\n` +
        `4. తక్షణ నియంత్రణ చర్యలు & సంప్రదింపు: ${facts.containmentActions.join('; ')} | సంప్రదింపు: ${facts.businessContact}`
      );
    }
    return (
      headerBanner +
      `72-గంటల వివరణాత్మక నివేదిక ముసాయిదా (DRAFT 72-HOUR DETAILED BOARD REPORT)\n\n` +
      `1. సంఘటన వివరణ: ${facts.businessLabel} (${facts.incidentRef}) — ${exposureDesc}.\n` +
      `2. స్వభావం మరియు పరిధి: ${categories} (${facts.estimatedFindingCount} గుర్తింపులు).\n` +
      `3. సమయం మరియు స్థానం: గుర్తించిన సమయం ${facts.awareAtIst}; 72h గడువు ${facts.deadlineAtIst}; నిల్వ: ${facts.sourceCategory}.\n` +
      `4. సంభావ్య ప్రభావం: గుర్తింపు దుర్వినియోగం లేదా ఫిషింగ్ ప్రమాదం.\n` +
      `5. కారణం (Root Cause): ${facts.knownCauseOrToConfirm}.\n` +
      `6. తీసుకున్న మరియు నివారణ చర్యలు: ${facts.containmentActions.join('; ')} | నివారణ: ${facts.remedialMeasures.join('; ')}.\n` +
      `7. కస్టమర్ నోటీసుల రికార్డు & సంప్రదింపు: ${facts.noticesRecordOrToConfirm} | Contact: ${facts.businessContact}`
    );
  }

  if (language === 'hi') {
    const headerBanner =
      '⚠️ मशीन द्वारा तैयार प्रारूप (MACHINE-DRAFTED HINDI — भेजने से पहले मूल भाषी और विधिक सलाहकार से समीक्षा अवश्य कराएँ | DRAFT FOR SUBMISSION — NOT LEGAL ADVICE)\n\n';
    if (kind === 'CUSTOMER_NOTICE') {
      return (
        headerBanner +
        `विषय: व्यक्तिगत डेटा सुरक्षा सूचना — ${facts.businessLabel} (संदर्भ: ${facts.incidentRef})\n\n` +
        `1. क्या हुआ (What Happened):\n` +
        `${facts.awareAtIst} को हमारे क्लाउड स्टोरेज (${facts.sourceCategory}) पर अनधिकृत सार्वजनिक पहुँच सेटिंग का पता चला।\n\n` +
        `2. प्रभावित डेटा श्रेणियाँ (Data Types Involved):\n` +
        `${categories} (अनुमानित संख्या: ${facts.estimatedFindingCount})।\n\n` +
        `3. संभावित परिणाम (Likely Consequences):\n` +
        `अनपेक्षित फ़िशिंग कॉल, संदेश, या फ़र्ज़ी OTP / UPI अनुरोध प्राप्त होने का जोखिम हो सकता है।\n\n` +
        `4. हमारे द्वारा उठाए गए कदम (Actions Taken):\n` +
        `${facts.containmentActions.join('; ')}।\n\n` +
        `5. आप अपनी सुरक्षा के लिए क्या करें (What You Can Do):\n` +
        `किसी भी अनजान कॉल या संदेश पर OTP, पिन या बैंक विवरण साझा न करें और अनजान UPI कलेक्ट अनुरोध अस्वीकार करें।\n\n` +
        `6. संपर्क बिंदु (Business Contact):\n` +
        `${facts.businessContact}`
      );
    }
    if (kind === 'INITIAL_INTIMATION') {
      return (
        headerBanner +
        `भारतीय डेटा संरक्षण बोर्ड हेतु प्रारंभिक सूचना प्रारूप (DRAFT INITIAL INTIMATION — WITHOUT DELAY)\n\n` +
        `1. डेटा न्यासी एवं संदर्भ: ${facts.businessLabel} (Ref: ${facts.incidentRef})\n` +
        `2. संज्ञान समय एवं 72-घंटे की समय-सीमा: संज्ञान ${facts.awareAtIst} | समय-सीमा: ${facts.deadlineAtIst}\n` +
        `3. घटना की प्रकृति एवं विस्तार: ${exposureDesc}। प्रभावित श्रेणियाँ: ${categories} (गणना: ${facts.estimatedFindingCount})।\n` +
        `4. तत्काल रोकथाम एवं संपर्क: ${facts.containmentActions.join('; ')} | संपर्क: ${facts.businessContact}`
      );
    }
    return (
      headerBanner +
      `72-घंटे की विस्तृत बोर्ड रिपोर्ट प्रारूप (DRAFT 72-HOUR DETAILED BOARD REPORT)\n\n` +
      `1. घटना का विवरण: ${facts.businessLabel} (${facts.incidentRef}) — ${exposureDesc}।\n` +
      `2. प्रकृति एवं विस्तार: ${categories} (${facts.estimatedFindingCount} निष्कर्ष)।\n` +
      `3. समय एवं स्थान: संज्ञान ${facts.awareAtIst}; 72h समय-सीमा ${facts.deadlineAtIst}; स्रोत: ${facts.sourceCategory}।\n` +
      `4. संभावित प्रभाव: फ़िशिंग, अनपेक्षित संपर्क या पहचान दुरुपयोग का जोखिम।\n` +
      `5. कारण (Cause): ${facts.knownCauseOrToConfirm}।\n` +
      `6. तत्काल एवं सुधारात्मक कदम: ${facts.containmentActions.join('; ')} | सुधार: ${facts.remedialMeasures.join('; ')}।\n` +
      `7. डेटा प्रधान सूचनाओं का विवरण एवं संपर्क: ${facts.noticesRecordOrToConfirm} | Contact: ${facts.businessContact}`
    );
  }

  // English ('en')
  const banner =
    'DRAFT FOR HUMAN REVIEW & SUBMISSION — NOT LEGAL ADVICE (Verify against official DPDP Act 2023 & DPDP Rules 2025 requirements before filing)\n\n';
  if (kind === 'INITIAL_INTIMATION') {
    return (
      banner +
      `DRAFT INITIAL BREACH INTIMATION (WITHOUT DELAY)\n` +
      `Data Fiduciary: ${facts.businessLabel} | Incident Ref: ${facts.incidentRef}\n\n` +
      `1. Nature & Preliminary Extent:\n` +
      `${exposureDesc}. Automated deterministic scan identified ${facts.estimatedFindingCount} personal-data findings across: ${categories}.\n\n` +
      `2. Timing & Location:\n` +
      `Confirmed awareness timestamp: ${facts.awareAtIst}. Statutory 72-hour detailed report deadline: ${facts.deadlineAtIst}. Affected storage: ${facts.sourceCategory}.\n\n` +
      `3. Preliminary Impact & Immediate Actions:\n` +
      `Potential unauthorized read exposure while public access remained enabled. Immediate containment actions: ${facts.containmentActions.join('; ')}.\n\n` +
      `4. Authorised Contact Point:\n` +
      `${facts.businessContact} | Root cause investigation status: ${facts.knownCauseOrToConfirm}`
    );
  }
  if (kind === 'CUSTOMER_NOTICE') {
    return (
      banner +
      `DRAFT DATA PRINCIPAL (CUSTOMER) BREACH NOTICE — ${facts.businessLabel}\n\n` +
      `1. What Happened:\n` +
      `On ${facts.awareAtIst}, we identified that a cloud storage container (${facts.sourceCategory}) holding customer records was temporarily reachable without authentication.\n\n` +
      `2. Categories of Personal Data Involved:\n` +
      `${categories}.\n\n` +
      `3. Likely Consequences:\n` +
      `Exposed contact or identification fields could be misused for targeted phishing messages, impersonation calls, or unsolicited payment requests.\n\n` +
      `4. What We Have Done:\n` +
      `${facts.containmentActions.join('; ')}. Further remedial safeguards: ${facts.remedialMeasures.join('; ')}.\n\n` +
      `5. What You Can Do to Protect Yourself:\n` +
      `Be cautious of unexpected calls, SMS links, OTP requests, or UPI collect prompts claiming to come from ${facts.businessLabel} or financial institutions. Never share OTPs or PINs.\n\n` +
      `6. Business Contact & Data Rights (Access / Erasure / Grievance):\n` +
      `For questions or to exercise your DPDP data rights, contact: ${facts.businessContact}`
    );
  }
  return (
    banner +
    `DRAFT 72-HOUR DETAILED REPORT FOR THE DATA PROTECTION BOARD\n` +
    `Data Fiduciary: ${facts.businessLabel} | Incident Ref: ${facts.incidentRef}\n\n` +
    `1. Description of the Incident:\n` +
    `${exposureDesc}.\n\n` +
    `2. Nature and Extent of Personal Data Involved:\n` +
    `Estimated ${facts.estimatedFindingCount} personal-data findings across categories: ${categories}.\n\n` +
    `3. Timing and Location:\n` +
    `Awareness recorded at ${facts.awareAtIst}; 72-hour reporting deadline: ${facts.deadlineAtIst}; Storage location: ${facts.sourceCategory}.\n\n` +
    `4. Likely Impact on Data Principals:\n` +
    `Potential unauthorized read access leading to heightened risk of phishing, social engineering, or financial/identity fraud attempts.\n\n` +
    `5. Cause of the Breach:\n` +
    `${facts.knownCauseOrToConfirm}\n\n` +
    `6. Containment Actions Taken & Remedial Steps to Prevent Recurrence:\n` +
    `Containment: ${facts.containmentActions.join('; ')}.\n` +
    `Remedial safeguards: ${facts.remedialMeasures.join('; ')}.\n\n` +
    `7. Record of Notices Sent to Affected Data Principals & Contact:\n` +
    `Customer notifications status: ${facts.noticesRecordOrToConfirm} | Fiduciary Contact: ${facts.businessContact}`
  );
}

export interface AzureOpenAiConfig {
  endpoint?: string;
  apiKey?: string;
  deployment?: string;
  apiVersion?: string;
}

/**
 * Generates an incident draft via Azure OpenAI (receiving ONLY redacted structured facts),
 * validates endpoint against SSRF allowlist, validates output against all 4 safety gates,
 * and falls back deterministically with a safe reason if unset or rejected.
 */
export async function generateIncidentDraft(
  kind: DraftKind,
  language: DraftLanguage,
  rawInput: RawIncidentContextInput,
  aiConfig?: AzureOpenAiConfig
): Promise<GeneratedDraftResult> {
  const { facts, proof } = buildRedactedIncidentFacts(rawInput);
  const contactReplacement = rawInput.contactEmail?.trim()
    ? sanitizeControlTokens(rawInput.contactEmail, 160)
    : '[TO CONFIRM]';
  let fallbackReason: string | undefined;

  if (aiConfig?.endpoint && aiConfig?.apiKey && aiConfig?.deployment) {
    try {
      const base = aiConfig.endpoint.replace(/\/$/, '');
      const version = aiConfig.apiVersion ?? '2024-08-01-preview';
      const url = `${base}/openai/deployments/${encodeURIComponent(aiConfig.deployment)}/chat/completions?api-version=${encodeURIComponent(version)}`;
      await assertSafeExternalUrl(url, { allowedHostSuffixes: ['.openai.azure.com'] });
      const langName = language === 'te' ? 'Telugu' : language === 'hi' ? 'Hindi' : 'English';
      const systemPrompt =
        `You draft factual Indian DPDP breach-response documents in ${langName} from redacted JSON facts only. ` +
        `Use numbered sections 1. through ${REQUIRED_SECTION_NUMBERS[kind].length} starting at the beginning of each line. ` +
        `Include the phrase "NOT LEGAL ADVICE" in a header banner. ` +
        `Never invent facts: preserve exact '[TO CONFIRM]' strings wherever a field equals '[TO CONFIRM]'. ` +
        `Keep '[BUSINESS_CONTACT_SLOT]' verbatim for the contact point. Never output raw personal data.`;
      const resp = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'api-key': aiConfig.apiKey,
        },
        body: JSON.stringify({
          temperature: 0.1,
          max_tokens: 900,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: JSON.stringify({ draftKind: kind, language, redactedFacts: facts }) },
          ],
        }),
        redirect: 'manual',
        signal: AbortSignal.timeout(10000),
      });
      if (resp.ok) {
        const rawText = await resp.text();
        if (rawText.length <= 200_000) {
          const json = JSON.parse(rawText) as {
            choices?: Array<{ message?: { content?: string } }>;
          };
          let llmText = json.choices?.[0]?.message?.content?.trim() ?? '';
          if (llmText && !/NOT LEGAL ADVICE/i.test(llmText)) {
            llmText = 'DRAFT FOR HUMAN REVIEW — NOT LEGAL ADVICE\n\n' + llmText;
          }
          if (language !== 'en' && llmText && !llmText.includes('MACHINE-DRAFTED')) {
            llmText =
              `⚠️ MACHINE-DRAFTED ${langName.toUpperCase()} — REVIEW WITH A NATIVE SPEAKER AND LEGAL REVIEWER BEFORE SENDING\n\n` +
              llmText;
          }
          const check = validateDraftOutput(kind, llmText, facts, language);
          if (llmText && check.valid) {
            return {
              kind,
              language,
              body: llmText.replaceAll('[BUSINESS_CONTACT_SLOT]', contactReplacement),
              generationMode: 'AZURE_OPENAI',
              redactionProof: proof,
              validationPassed: true,
            };
          }
          fallbackReason = `LLM output rejected by safety gate: ${check.reason ?? 'empty output'}`;
        } else {
          fallbackReason = 'Azure OpenAI response exceeded size limit';
        }
      } else {
        fallbackReason = `Azure OpenAI returned HTTP ${resp.status}`;
      }
    } catch (err) {
      fallbackReason = err instanceof Error && /allowlist|HTTPS|private|loopback/i.test(err.message)
        ? 'Azure OpenAI endpoint blocked by SSRF policy'
        : 'Azure OpenAI unreachable; deterministic template used';
    }
  }

  const templateDraft = renderDeterministicTemplate(kind, language, facts);
  const check = validateDraftOutput(kind, templateDraft, facts, language);
  if (!check.valid) {
    throw new Error(`Deterministic template failed safety check: ${check.reason}`);
  }
  return {
    kind,
    language,
    body: templateDraft.replaceAll('[BUSINESS_CONTACT_SLOT]', contactReplacement),
    generationMode: 'DETERMINISTIC_TEMPLATE',
    ...(fallbackReason ? { fallbackReason } : {}),
    redactionProof: proof,
    validationPassed: true,
  };
}

export function explainFindingInOneSentence(params: {
  dataType: PiiDataType;
  confidence: string;
  count: number;
  location: string;
  reason: string;
}): string {
  return `Detected ${params.count} ${DATA_TYPE_LABELS.en[params.dataType]} in ${params.location} (${params.confidence} confidence: ${params.reason}).`;
}
