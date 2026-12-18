import { extractReportRemarks } from '../lib/terminalReportRemarks.js';
import { assertCompulsoryInitialBill } from '../lib/initialBillRules.js';
import { hasConfirmedPayment } from '../lib/pvPaymentHistory.js';
import { feeTemplateSnapshot } from '../lib/feeTemplateContract.js';
import { isSessionVerificationError, sessionRoleAllowed } from '../lib/sessionVerification.js';
import { voucherProviders, supportsVoucherItemProviders } from '../lib/pvProviders.js';
import { identityRetry, recoveryPayload, listRetryOperations } from '../lib/identityRetry.js';
import { validateTimetableWorkspace, validatePublishedTimetable } from '../lib/timetableRules.js';
import { rawAssessment, normalizeAssessment } from '../lib/assessmentRules.js';
import { stripCredentials } from '../lib/recordRules.js';
import { allocationNotes } from '../lib/paymentAllocations.js';
/**
 * REMALJ Carewell Inspirational School - Backend & SMS Gateway API Service Client
 * Backend Base URL: https://rcis-backend.onrender.com/api/v1
 * SMS Gateway: SMSOnlineGH (v4 API)
 */

const LIVE_API_ORIGIN = 'https://rcis-backend.onrender.com/api/v1';
const API_BASE_URL = import.meta.env?.VITE_API_BASE_URL || 'https://rcis-backend.onrender.com/api/v1';

function requireUacPhone(value) {
  const phone = String(value || '').trim();
  const normalized = phone.replace(/[\s()-]/g, '').replace(/^\+/, '').replace(/^0/, '233');
  if (!/^\d{10,15}$/.test(normalized)) {
    throw new Error('A valid phone number is required for UAC credentials SMS.');
  }
  return phone;
}

export function extractAuthToken(res) {
  if (!res || typeof res !== 'object') return '';
  const nested = res.data && typeof res.data === 'object' ? res.data : {};
  return String(
    res.token
    || res.access_token
    || res.accessToken
    || res.sims_token
    || nested.token
    || nested.access_token
    || ''
  ).trim();
}

function applyAuthSession(res) {
  const token = extractAuthToken(res);
  if (token) setAuthToken(token);
  const user = res?.user || res?.data?.user;
  if (user) setAuthUser(user);
  return token;
}

export function hasLiveDatabaseSession() {
  // Token presence permits a request; only the server establishes validity.
  // Bearer tokens are not required to have a particular JWT header prefix.
  return Boolean(getAuthToken());
}

export function getAuthToken() {
  return (localStorage.getItem('auth_token') || '').trim();
}

export function setAuthToken(token) {
  if (token) {
    localStorage.setItem('auth_token', token);
  } else {
    localStorage.removeItem('auth_token');
  }
}

export function getAuthUser() {
  try {
    const saved = localStorage.getItem('auth_user');
    return saved ? JSON.parse(saved) : null;
  } catch {
    return null;
  }
}

export function getUserFullName(user = getAuthUser()) {
  if (!user || typeof user !== 'object') return '';
  const explicit = [user.fullName, user.full_name, user.teacherName, user.teacher_name]
    .map((value) => String(value || '').trim())
    .find(Boolean);
  if (explicit) return explicit;
  const parts = [
    user.firstName || user.first_name,
    user.otherNames || user.other_names || user.middleName || user.middle_name,
    user.lastName || user.last_name || user.surname,
  ].map((value) => String(value || '').trim()).filter(Boolean);
  if (parts.length) return parts.join(' ');
  return String(user.name || '').trim();
}

export function setAuthUser(user) {
  if (user) {
    localStorage.setItem('auth_user', JSON.stringify(user));
  } else {
    localStorage.removeItem('auth_user');
  }
}

const pendingCreates = new Map();
async function createOnce(endpoint, payload, { multipart = false, cacheSuccess = true, durableIdentity = false, replayCompleted = true } = {}) {
  if (endpoint.startsWith('/finance/') && getAuthUser()?.requiresSecondFactor === true) throw new Error('Complete server-side PIN verification before submitting. No request was sent.');
  const body = JSON.stringify(payload);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body));
  const retry = durableIdentity ? await identityRetry(endpoint, getAuthUser()?.id || getAuthToken() || 'public', payload, localStorage, { replayCompleted }) : null;
  const key = retry?.key || Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  const scope = `${getAuthToken()}:${endpoint}:${key}`;
  if (pendingCreates.has(scope)) return pendingCreates.get(scope);
  const requestBody = multipart ? new FormData() : body;
  if (multipart) requestBody.append('metadata', body);
  retry?.dispatched();
  const operation = request(endpoint, { method: 'POST', headers: { 'Idempotency-Key': key }, body: requestBody }).then(saved => {
    if (['/finance/service-providers', '/finance/vouchers'].includes(endpoint)) {
      const body = saved.data || saved;
      const record = body.provider || body.voucher || body.payment_voucher || body.paymentVoucher || body;
      if (!isUuid(record?.id)) throw new Error('The server response did not confirm a saved database record. Reconcile or retry the original request with its original key.');
    }
    if (/\/items\/[^/]+\/authorize$/.test(endpoint)) {
      const voucher = saved.voucher || saved.data?.voucher;
      const item = voucher?.items?.find(item => String(item.id) === decodeURIComponent(endpoint.split('/').at(-2)));
      const expected = payload.decision === 'approve' ? ['APPROVED','VALIDATED'] : ['DECLINED','REJECTED'];
      if (String(voucher?.id) !== decodeURIComponent(endpoint.split('/').at(-4)) || !expected.includes(String(item?.status).toUpperCase())) throw new Error('The server did not confirm this item decision. Retry the original request.');
    }
    return saved;
  });
  pendingCreates.set(scope, operation);
  try { const saved = await operation; retry?.complete(); if (!cacheSuccess) pendingCreates.delete(scope); return saved; } catch (error) { pendingCreates.delete(scope); try { retry?.rejected(error); } catch {} throw error; }
}


async function stableBillKey(payload) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(payload)));
  return `bill:${Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')}`;
}

async function originalAuthRequest(endpoint, options = {}) {
  const urls = [`${API_BASE_URL}${endpoint}`];
  if (import.meta.env?.DEV && API_BASE_URL.startsWith('/') && LIVE_API_ORIGIN) {
    urls.push(`${LIVE_API_ORIGIN}${endpoint}`);
  }
  const token = getAuthToken();

  const headers = {
    ...options.headers,
  };

  if (!(options.body instanceof FormData) && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const config = {
    ...options,
    headers,
  };

  let lastError = null;
  for (const url of urls) {
  try {
    const response = await fetch(url, config);
      const text = await response.text();
      let data = null;
      if (text && text.trim()) {
        try {
          data = JSON.parse(text);
        } catch {
          data = null;
        }
      }
    if (!response.ok) {
      let errorMessage = `HTTP ${response.status} ${response.statusText}`;
        if (data && data.detail) {
          if (Array.isArray(data.detail)) {
            console.error(`[FastAPI 422 Validation Error on ${endpoint}]:`, data.detail);
            const formatted = data.detail
              .map(d => {
                const loc = Array.isArray(d.loc) ? d.loc.filter(x => x !== 'body').join('.') : d.loc;
                return `[${loc}]: ${d.msg}`;
              })
              .join('; ');
            errorMessage = `FastAPI Validation Error (HTTP 422): ${formatted}`;
          } else {
            errorMessage = typeof data.detail === 'string'
              ? data.detail
              : JSON.stringify(data.detail);
          }
        } else if (data && data.message) {
          errorMessage = data.message;
        } else if (response.status >= 500) {
          errorMessage = `The school server is temporarily unavailable (HTTP ${response.status}). Please try again shortly. If this continues, contact the system administrator.`;
        } else if (text && text.trim() && !/^\s*</.test(text)) {
          errorMessage = text.trim().slice(0, 300);
        }
        lastError = new Error(errorMessage);
        lastError.status = response.status;
        lastError.payload = data;
        lastError.retryAfter = response.headers.get('Retry-After');
        if (token === getAuthToken() && isSessionVerificationError(lastError) && !endpoint.startsWith('/auth/')) window.dispatchEvent(new Event('says_reauthenticate'));
        if (response.status >= 400 && response.status < 500) throw lastError;
        continue;
      }
      if (data !== null && data !== undefined) return data;
      return { success: true, status: response.status };
  } catch (err) {
      lastError = err instanceof TypeError
        ? new Error('Unable to connect to the school server. Check your internet connection and try again shortly.')
        : err;
      if (err?.status >= 400 && err?.status < 500) throw err;
      if (err && /FastAPI|HTTP 4/.test(String(err.message || ''))) throw err;
    }
  }
  console.warn(`[API Client Warning] Request to ${endpoint} failed:`, lastError?.message);
  throw lastError || new Error(`Request to ${endpoint} failed`);
}

export async function request(endpoint, options = {}) {
  if (endpoint.startsWith('/auth/') || endpoint.startsWith('/sims-auth/')) return originalAuthRequest(endpoint, options);
  const { includeResponseMetadata = false, ...fetchOptions } = options;
  const token = getAuthToken();
  const headers = { ...options.headers };
  if (!(options.body instanceof FormData)) headers['Content-Type'] ||= 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const response = await fetch(`${API_BASE_URL}${endpoint}`, { ...fetchOptions, headers, signal: controller.signal });
    const text = await response.text();
    if (token !== getAuthToken()) throw new Error('Session changed. Please retry from the current account.');
    let data;
    try { data = text ? JSON.parse(text) : null; }
    catch { throw new Error('The server returned an invalid JSON response. The operation was not confirmed.'); }
    if (!response.ok || data?.success === false) {
      const detail = data?.detail || data?.message || `HTTP ${response.status}`;
      const message = Array.isArray(detail) ? detail.map(item => `${(item.loc || []).filter(part => part !== 'body').join(' → ') || 'Request'}: ${item.msg || 'Invalid value'}`).join('; ') : typeof detail === 'string' ? detail : 'The server rejected this request.';
      const error = new Error(message);
      error.status = response.status;
      error.payload = data;
      if (isSessionVerificationError(error)) window.dispatchEvent(new Event('says_reauthenticate'));
      throw error;
    }
    if (response.status === 204) return { success: true, status: 204 };
    if (!data || typeof data !== 'object') throw new Error('The server did not confirm this operation.');
    return includeResponseMetadata ? { data, totalCount: response.headers.get('X-Total-Count') } : data;
  } catch (error) {
    if (error.name === 'AbortError') throw new Error('The server timed out. Check the record before retrying.');
    if (error instanceof TypeError && /load failed|failed to fetch|networkerror|network request failed/i.test(error.message)) {
      const reading = ['GET', 'HEAD'].includes(String(options.method || 'GET').toUpperCase());
      const connectionError = new Error(reading
        ? 'Could not load records from the server. Check the connection and refresh.'
        : 'The connection to the payment/data server failed before a response could be read. The save outcome is unknown. Check the saved record before retrying; keep the original payment request key.');
      connectionError.code = 'NETWORK_RESPONSE_UNAVAILABLE';
      connectionError.cause = error;
      throw connectionError;
    }
    throw error;
  } finally { clearTimeout(timer); }
}

export function sanitizePostedBillItems(items = []) {
  return (Array.isArray(items) ? items : [])
    .map((item) => ({
      details: String(item?.details || item?.description || item?.name || 'Fee item').trim().slice(0, 100) || 'Fee item',
      amount: Number(item?.amount ?? item?.fee ?? 0) || 0,
      serviceId: String(item?.serviceId || item?.service_id || item?.id || '').trim(),
    }))
    .filter((item) => item.details);
}

export function classLevelForBillPost(level) {
  const raw = String(level || '').trim();
  if (!raw) return 'Basic 1';
  const basic = raw.match(/basic\s*([1-9])/i);
  if (basic) return `Basic ${basic[1]}`;
  const kg = raw.match(/(?:kindergarten|kg)\s*([12])/i);
  if (kg) return `Kindergarten ${kg[1]}`;
  const nur = raw.match(/nursery\s*([12])/i);
  if (nur) return `Nursery ${nur[1]}`;
  if (/creche/i.test(raw)) return 'Creche';
  return raw.replace(/\s+[A-D]$/i, '').slice(0, 50) || 'Basic 1';
}

function isOfficialStudentCode(value) {
  return /^(REMALJ|RCIS)-\d{4}-/i.test(String(value || '').trim());
}

function isUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(value || '').trim());
}

export function mapExamRegistration(raw, fallback = {}) {
  const source = raw?.registration || raw?.data || raw || {};
  if (!source || typeof source !== 'object' || Array.isArray(source)) return null;
  const id = source.id || source.registration_id || source._id || '';
  const studentId = source.student_id || source.studentId || fallback.studentUuid || fallback.studentId || '';
  if (!id && !studentId) return null;
  const subjects = source.subjects || fallback.subjects || [];
  return {
    id: id || studentId,
    studentId,
    studentName: source.student_name || source.studentName || fallback.studentName || '',
    classLevel: source.class_level || source.classLevel || fallback.classLevel || '',
    subClass: source.sub_class || source.subClass || source.class_section || source.section || fallback.subClass || fallback.classSection || '',
    gender: source.gender || source.sex || fallback.gender || '',
    academicYear: source.academic_year || source.academicYear || fallback.academicYear || '',
    term: source.term || fallback.term || '',
    examType: source.exam_type || source.examType || fallback.examType || '',
    examCenter: source.exam_center || source.examCenter || fallback.examCenter || '',
    subjects: Array.isArray(subjects) ? subjects : [],
    indexNumber: source.index_number || source.indexNumber || fallback.indexNumber || '',
    notes: source.notes || fallback.notes || '',
    status: source.status || 'Registered - Hall Pass Valid',
    registeredAt: String(source.created_at || source.registered_at || source.registeredAt || new Date().toISOString()).slice(0, 10),
    registeredBy: source.registered_by || source.registeredBy || 'Academic Head / Admin',
  };
}

export function extractExamRegistrations(raw) {
  const list = Array.isArray(raw) ? raw
    : Array.isArray(raw?.registrations) ? raw.registrations
    : Array.isArray(raw?.items) ? raw.items
    : Array.isArray(raw?.data) ? raw.data
    : Array.isArray(raw?.results) ? raw.results
    : [];
  return list.map((item) => mapExamRegistration(item)).filter(Boolean);
}

function resolveBillStudentId(student = {}) {
  const code = String(student.studentId || student.student_id || student.student_code || '').trim();
  if (isOfficialStudentCode(code)) return code;
  const uuid = String(student.id || student.uuid || student.backendId || '').trim();
  if (isUuid(uuid)) return uuid;
  const candidates = [code, uuid, student.studentId, student.id];
  for (const candidate of candidates) {
    const value = String(candidate || '').trim();
    if (!value) continue;
    if (/^stu(-bulk)?-/i.test(value) || /^fee-(acc-)?/i.test(value)) continue;
    return value;
  }
  return '';
}

function studentMergeIdentities(canonicalId, duplicateIds) {
  const ids = Array.isArray(duplicateIds) ? [...new Set(duplicateIds)] : [];
  if (!isUuid(canonicalId) || !ids.length || ids.some(id => !isUuid(id) || id === canonicalId)) {
    throw new Error('Choose distinct database student UUIDs for the merge; names and email addresses are not identifiers.');
  }
  return { canonical_student_id: canonicalId, duplicate_student_ids: ids.sort() };
}

function billStudentIdCandidates(student = {}) {
  const seen = new Set();
  const ids = [];
  const push = (value) => {
    const id = String(value || '').trim();
    if (!id || seen.has(id)) return;
    if (/^stu(-bulk)?-/i.test(id) || /^fee-(acc-)?/i.test(id)) return;
    seen.add(id);
    ids.push(id);
  };
  const code = String(student.studentId || student.student_id || student.student_code || '').trim();
  const uuid = String(student.id || student.uuid || student.backendId || '').trim();
  if (isUuid(uuid)) push(uuid);
  if (isOfficialStudentCode(code)) push(code);
  push(code);
  push(uuid);
  return ids;
}

function normalizeBillTerm(term) {
  const raw = String(term || 'Term 1').trim();
  const match = raw.match(/term\s*([1-3])/i);
  return match ? `Term ${match[1]}` : raw.slice(0, 50);
}

function billDueDate(preferred) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const parsed = preferred ? new Date(preferred) : null;
  if (parsed && !Number.isNaN(parsed.getTime()) && parsed >= today) {
    return String(preferred).slice(0, 10);
  }
  const future = new Date(today);
  future.setDate(future.getDate() + 30);
  return future.toISOString().slice(0, 10);
}

export function extractStudentList(raw) {
  if (Array.isArray(raw)) return raw;
  if (!raw || typeof raw !== 'object') return [];
  for (const key of ['students', 'onboardedStudents', 'onboarded_students', 'learners', 'roster', 'data', 'records', 'items', 'results']) {
    if (Array.isArray(raw[key])) return raw[key];
  }
  if (raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data)) {
    return extractStudentList(raw.data);
  }
  if (raw.student && typeof raw.student === 'object') return [raw.student];
  return [];
}

function studentNamesMatch(a, b) {
  const n = (value) => String(value || '').toLowerCase().replace(/\s+/g, ' ').trim();
  return Boolean(n(a) && n(a) === n(b));
}

function optionalServiceId(item, name) {
  const explicit = String(item?.serviceId || item?.service_id || item?.id || '').trim();
  if (explicit && !/^optional:/i.test(explicit)) return explicit.slice(0, 100);
  const slug = String(name || '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100);
  return slug || 'optional-service';
}

function splitBillItemsForStudentLedger(items = []) {
  const list = sanitizePostedBillItems(items);
  let tuitionFee = 0;
  let stationeryFee = 0;
  const optionalServices = [];
  const stationeryBreakdown = [];
  list.forEach((item) => {
    const details = item.details.replace(/^OPTIONAL:\s*/i, '').trim();
    const lower = item.details.toLowerCase();
    if (/^optional:/.test(lower) || /motivation levy|bus transport|feeding|pick up card|lunch|canteen/.test(lower)) {
      optionalServices.push({
        service_id: optionalServiceId(item, details),
        name: details.slice(0, 255) || 'Optional service',
        amount: item.amount,
      });
      return;
    }
    if (/stationer|textbook|exercise book/.test(lower)) {
      stationeryFee += item.amount;
      stationeryBreakdown.push({
        name: details.slice(0, 255) || 'Stationery',
        cost: item.amount,
      });
      return;
    }
    tuitionFee += item.amount;
  });
  return {
    tuition_fee: tuitionFee,
    stationery_fee: stationeryFee,
    optional_services: optionalServices,
    stationery_package_breakdown: stationeryBreakdown,
  };
}

function isAlreadyBilledError(error) {
  const msg = String(error?.message || error || '');
  return error?.status === 409 || /already exists|already been billed|active bill already exists|duplicate/i.test(msg);
}

function isLockedPeriodError(error) {
  const msg = String(error?.message || error || '');
  return (error?.status === 400 && /lock/i.test(msg)) || /period is currently locked|accounting period.*lock/i.test(msg);
}

function isStudentMissingError(error) {
  const msg = String(error?.message || error || '');
  return error?.status === 404 || /does not match any existing student|student not found/i.test(msg);
}

function newIdempotencyKey(studentId, term, year) {
  const uuid = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return `${uuid}:${studentId}:${term}:${year}`;
}

export function mapStudentLedgerFromApi(raw = {}) {
  const source = Array.isArray(raw) ? { ledger_entries: raw } : (raw || {});
  const entries = Array.isArray(source.ledger_entries)
    ? source.ledger_entries
    : (source.entries || source.transactions || source.data || []);
  return {
    studentId: source.student_id || source.studentId || '',
    studentName: source.student_name || source.studentName || '',
    classLevel: source.class_level || source.classLevel || '',
    currentBalance: Number(source.current_balance ?? source.balance ?? 0) || 0,
    entries: (Array.isArray(entries) ? entries : []).map((entry, idx) => {
      const type = String(entry.type || entry.transaction_type || entry.entry_type || '').toUpperCase();
      const explicitDebit = Number(entry.debit ?? 0) || 0;
      const explicitCredit = Number(entry.credit ?? 0) || 0;
      const amount = Number(entry.amount || 0) || 0;
      const isDebit = explicitDebit > 0 || /DEBIT|BILL|LEVY|CHARGE/.test(type);
      const isCredit = explicitCredit > 0 || /CREDIT|RECEIPT|PAYMENT|WAIVER/.test(type);
      return {
        id: entry.id || entry.reference || `led-${idx}`,
        date: entry.date || entry.posted_at || entry.created_at || '',
        reference: entry.reference || entry.ref || entry.receipt_number || entry.invoice_number || '',
        description: entry.description || entry.narration || entry.notes || type || 'Ledger entry',
        notes: entry.notes || '',
        allocations: entry.allocations,
        payerName: entry.payerName || entry.payer_name || '',
        paymentMethod: entry.paymentMethod || entry.payment_method || '',
        type: type || (isDebit ? 'DEBIT' : isCredit ? 'CREDIT' : ''),
        debit: explicitDebit || (isDebit ? amount : 0),
        credit: explicitCredit || (isCredit && !isDebit ? amount : 0),
        amount,
        balance: Number(entry.balance ?? entry.running_balance ?? 0) || 0,
      };
    }),
  };
}

async function runInChunks(items, worker, size = 5) {
  const results = [];
  for (let i = 0; i < items.length; i += size) {
    const slice = items.slice(i, i + size);
    const part = await Promise.allSettled(slice.map((item) => worker(item)));
    results.push(...part);
  }
  return results;
}

// Score sheet entries carry the full class-test breakdown so a saved sheet can be reopened and edited
function scoreSheetPayload(entry) {
  const raw = rawAssessment(entry);
  const subCls = entry.subClass || entry.sub_class || entry.subClassLevel || entry.classSection;
  return {
    entry_key: entry.entryKey || entry.entry_key,
    academic_year: entry.year || entry.academicYear || entry.academic_year,
    class_level: entry.classLevel || entry.class_level,
    sub_class: subCls,
    sub_class_level: entry.subClassLevel || subCls,
    term: entry.term,
    subject: entry.subject,
    category: entry.category,
    instructor: entry.instructor,
    exam_date: entry.examDate || entry.exam_date,
    score_format: 'raw',
    class_test_max: raw.max,
    class_test_total_max: entry.classTestTotalMax,
    exam_score_max: entry.examScoreMax,
    scores: [
      {
        student_id: entry.studentId || entry.student_id,
        student_code: entry.studentId || entry.student_id,
        student_name: entry.studentName || entry.student_name,
        sub_class: subCls,
        arrival_test: raw.marks[0],
        class_test_1: raw.marks[1],
        class_test_2: raw.marks[2],
        class_test_3: raw.marks[3],
        class_test_total: entry.classTestTotal == null ? null : Number(entry.classTestTotal),
        class_score: raw.classScore,
        exam_score: raw.examScore,
        teacher_note: entry.teacherNote ?? entry.teacher_note ?? '',
        has_class_score: true,
        has_exam_score: raw.examScore !== null,
        status: entry.status || null,
      },
    ],
    submit_kind: entry.submitKind,
    status: entry.status || undefined,
    has_class_score: true,
    has_exam_score: raw.examScore !== null,
  };
}

export const mapScoreSheetEntry = normalizeAssessment;

function mapClassTeacherDashboard(res) {
  if (!res || typeof res !== 'object') return null;
  const teacherRaw = res.teacher || res.profile || {};
  const statsRaw = res.stats || {};
  const studentList = Array.isArray(res.students) ? res.students : (res.roster || []);
  const activityList = Array.isArray(res.activity) ? res.activity : (res.recent_activity || []);
  const subjectList = Array.isArray(res.subjects) ? res.subjects : (res.subject_performance || []);
  const transportRaw = res.transport || null;

  return {
    teacher: {
      fullName: teacherRaw.fullName || teacherRaw.full_name || teacherRaw.name || '',
      staffId: teacherRaw.staffId || teacherRaw.staff_id || '',
      classAssigned: teacherRaw.classAssigned || teacherRaw.class_assigned || '',
      designation: teacherRaw.designation || teacherRaw.teacher_designation || 'class_teacher',
    },
    stats: {
      totalStudents: statsRaw.totalStudents ?? statsRaw.total_students,
      classesToday: statsRaw.classesToday ?? statsRaw.classes_today,
      classesRemaining: statsRaw.classesRemaining ?? statsRaw.classes_remaining,
      assignmentsDue: statsRaw.assignmentsDue ?? statsRaw.assignments_due,
      assignmentsUngraded: statsRaw.assignmentsUngraded ?? statsRaw.assignments_ungraded,
      averageClassScore: statsRaw.averageClassScore ?? statsRaw.average_class_score,
      averageScoreDelta: statsRaw.averageScoreDelta ?? statsRaw.average_score_delta,
    },
    students: studentList.map((student) => {
      if (!student || typeof student !== 'object') return null;
      const name = student.fullName || student.full_name || student.name || '';
      if (!name) return null;
      return {
        name,
        class: student.classLevel || student.class_level || student.level || student.class || '',
        id: student.id || student.student_uuid || student.student_id || student.studentId || '',
        studentId: student.studentId || student.student_code || student.student_id_code || student.student_id || '',
        studentUuid: student.student_uuid || student.id || '',
        subClass: student.sub_class || student.subClass || student.class_section || '',
        attendance: student.attendancePercent ?? student.attendance_percent ?? student.attendancePercentage ?? student.attendance_percentage ?? student.attendance ?? null,
        mathGrade: student.mathGrade || student.math_grade || student.mathsGrade || student.maths_grade || '—',
        sciGrade: student.scienceGrade || student.science_grade || student.sciGrade || '—',
        email: student.email || student.studentEmail || student.student_email || '',
        status: student.status || 'Enrolled',
      };
    }).filter(Boolean),
    activity: activityList.map((item) => {
      if (!item || typeof item !== 'object') return null;
      const text = item.text || item.message || '';
      if (!text) return null;
      return {
        text,
        time: item.time || item.time_label || item.occurred_at || '',
        tone: item.tone || item.severity || 'success',
      };
    }).filter(Boolean),
    subjects: subjectList.map((item) => {
      if (!item || typeof item !== 'object') return null;
      const subject = item.subject || item.name || '';
      if (!subject) return null;
      return {
        subject,
        pct: Number(item.percent ?? item.pct ?? item.average ?? 0),
      };
    }).filter(Boolean),
    transport: transportRaw ? {
      routeLabel: transportRaw.routeLabel || transportRaw.route_label || transportRaw.name || '',
      studentsOnBoard: transportRaw.studentsOnBoard ?? transportRaw.students_on_board ?? 0,
      capacity: transportRaw.capacity ?? 0,
      nextStop: transportRaw.nextStop || transportRaw.next_stop || '',
      eta: transportRaw.eta || '',
      progressPercent: Number(transportRaw.progressPercent ?? transportRaw.progress_percent ?? 0),
      stopsLeft: transportRaw.stopsLeft ?? transportRaw.stops_left ?? 0,
    } : null,
  };
}

function mapClassTeacherCredential(item) {
  if (!item || typeof item !== 'object') return null;
  return {
    id: item.id || item.staffId || item.staff_id,
    teacherName: item.teacherName || item.teacher_name || '',
    classAssigned: item.classAssigned || item.class_assigned || '',
    staffId: item.staffId || item.staff_id || '',
    passcode: item.passcode || '',
    phone: item.phone || item.phoneNumber || item.phone_number || '',
    issuedAt: item.issuedAt || item.issued_at || '',
    smsStatus: item.smsStatus || item.sms_status || '',
  };
}

function staffProfilePayload(staffData = {}) {
  const name = staffData.name || staffData.full_name || staffData.fullName;
  const staffCode = staffData.staffId || staffData.staff_code || staffData.staff_id;
  const role = staffData.role || staffData.designation;
  const subject = staffData.subject || staffData.department;
  const classAssigned = staffData.classAssigned || staffData.class_assigned;
  const phone = staffData.phone || staffData.phone_number;
  const email = staffData.email;
  const payload = {};
  if (name) payload.full_name = name;
  if (staffCode) payload.staff_code = staffCode;
  if (role) payload.designation = role;
  if (subject) payload.department = subject;
  if (classAssigned) payload.class_assigned = classAssigned;
  const mainClass = staffData.mainClass || staffData.main_class;
  if (mainClass) payload.main_class = mainClass;
  if (phone) payload.phone = phone;
  if (email) payload.email = email;
  return payload;
}

function saveRegisteredAccount(acc) {
  try {
    const raw = localStorage.getItem('registered_accounts');
    const list = raw ? JSON.parse(raw) : {};
    list[acc.email.toLowerCase()] = acc;
    localStorage.setItem('registered_accounts', JSON.stringify(list));
  } catch (e) {}
}

function readRegisteredAccounts() {
  try {
    const raw = localStorage.getItem('registered_accounts');
    const list = raw ? JSON.parse(raw) : {};
    return list && typeof list === 'object' ? list : {};
  } catch {
    return {};
  }
}

export function lookupRegisteredAccount(emailOrStaffId) {
  const key = String(emailOrStaffId || '').trim().toLowerCase();
  if (!key) return null;
  const list = readRegisteredAccounts();
  if (list[key]) return list[key];
  return Object.values(list).find((account) => {
    if (!account || typeof account !== 'object') return false;
    return [account.email, account.staffId, account.staff_id]
      .some((value) => String(value || '').trim().toLowerCase() === key);
  }) || null;
}

function lookupDirectoryTeacher(email, staffId) {
  try {
    const data = JSON.parse(localStorage.getItem('remalj-portal-live-data-v3') || '{}');
    const directory = Array.isArray(data.teacherDirectory) ? data.teacherDirectory : [];
    const emailKey = String(email || '').trim().toLowerCase();
    const staffKey = String(staffId || '').trim().toLowerCase();
    return directory.find((teacher) => {
      const teacherEmail = String(teacher.email || '').trim().toLowerCase();
      const teacherStaff = String(teacher.staffId || teacher.staff_id || '').trim().toLowerCase();
      return (emailKey && teacherEmail === emailKey) || (staffKey && teacherStaff === staffKey);
    }) || null;
  } catch {
    return null;
  }
}

export function isClassTeacherAccount(user) {
  if (!user || typeof user !== 'object') return false;
  const designations = [user.teacherDesignation, user.teacher_designation, user.designation, user.role]
    .map(value => String(value || '').trim().toLowerCase().replace(/[\s-]+/g, '_'));
  if (designations.includes('class_teacher')) return true;
  if (String(user.role || '').toLowerCase() === 'class teacher') return true;
  if (user.isClassTeacher === true || user.is_class_teacher === true) return true;
  if (user.requiresClassTeacherPasscode === true || user.requires_class_teacher_passcode === true) return true;
  return false;
}

export function enrichTeacherSession(user = {}) {
  const email = String(user.email || '').trim();
  const local = lookupRegisteredAccount(email) || lookupRegisteredAccount(user.staffId || user.staff_id);
  const directory = lookupDirectoryTeacher(email, user.staffId || user.staff_id || local?.staffId);
  const classTeacher = isClassTeacherAccount(user)
    || isClassTeacherAccount(local)
    || isClassTeacherAccount(directory)
    || String(directory?.role || '').toLowerCase().includes('class teacher');
  const classAssigned = user.classAssigned
    || user.class_assigned
    || local?.assignedClass
    || local?.classAssigned
    || local?.classLevel
    || directory?.classAssigned
    || directory?.class_assigned
    || '';
  const staffId = user.staffId || user.staff_id || local?.staffId || directory?.staffId || '';
  const fullName = user.fullName || user.full_name || user.name || local?.fullName || directory?.name || email;
  const session = {
    ...local,
    ...directory,
    ...user,
    email: email || local?.email || directory?.email || '',
    fullName,
    name: fullName,
    staffId,
    classAssigned,
    class_assigned: classAssigned,
    role: 'teacher',
    teacherDesignation: classTeacher ? 'class_teacher' : (user.teacherDesignation || user.teacher_designation || 'subject_teacher'),
    teacher_designation: classTeacher ? 'class_teacher' : (user.teacher_designation || user.teacherDesignation || 'subject_teacher'),
    isClassTeacher: classTeacher,
    is_class_teacher: classTeacher,
  };
  delete session.password;
  delete session.passcode;
  return session;
}

export const DEMO_CLASS_TEACHER_ACCOUNTS = [
  {
    id: 'usr_ct_demo_01',
    fullName: 'Ms. Efua Boateng',
    email: 'classteacher@remaljcarewell.edu.gh',
    phone: '024 900 2200',
    role: 'class_teacher',
    teacherDesignation: 'class_teacher',
    status: 'Active',
    staffId: 'CT-2026-DEMO',
    password: 'ClassTeacher2026!',
    passcode: '2468',
    assignedClass: 'Basic 1A',
    classLevel: 'Basic 1',
    subClass: 'Basic 1A',
    department: 'Class Tutors',
  },
  {
    id: 'usr_ct_demo_02',
    fullName: 'Mrs. Abena Sarfo',
    email: 'a.sarfo@remaljcarewell.edu.gh',
    phone: '024 900 1104',
    role: 'class_teacher',
    teacherDesignation: 'class_teacher',
    status: 'Active',
    staffId: 'STF-2026-004',
    password: 'ClassTeacher2026!',
    passcode: '1357',
    assignedClass: 'Basic 2A',
    classLevel: 'Basic 2',
    subClass: 'Basic 2A',
    department: 'English Language',
  },
];

export function ensureDemoClassTeacherAccounts() {
  try {
    const list = readRegisteredAccounts();
    const demoKeys = new Set(
      DEMO_CLASS_TEACHER_ACCOUNTS.flatMap((account) => [account.email, account.staffId])
        .map((value) => String(value || '').trim().toLowerCase())
        .filter(Boolean)
    );
    let changed = false;
    Object.keys(list).forEach((key) => {
      const item = list[key] || {};
      const email = String(item.email || key).trim().toLowerCase();
      const staffId = String(item.staffId || '').trim().toLowerCase();
      if (demoKeys.has(String(key).trim().toLowerCase()) || demoKeys.has(email) || demoKeys.has(staffId) || email.endsWith('@class-teacher.local')) {
        delete list[key];
        changed = true;
      }
    });
    if (changed) localStorage.setItem('registered_accounts', JSON.stringify(list));
  } catch (e) {}
}

function loginFromDemoTeacher() {
  return null;
}

export const api = {
  assignTeacherSubjects: (userId, subjects) => request(`/academic/teachers/${encodeURIComponent(userId)}/subjects`, {
    method: 'PUT', body: JSON.stringify({ subjects }),
  }),
  getAssessmentReport: (scope) => request(`/academic/assessment-reports?${new URLSearchParams(
    Object.entries(scope).filter(([, value]) => value != null && String(value).trim() !== '')
  )}`),
  getTerminalReportRemarks: async () => extractReportRemarks(await request('/academic/report-setup')),
  saveTerminalReportRemark: (studentId,payload) => request(`/academic/terminal-report-remarks/${encodeURIComponent(studentId)}`,{method:'PUT',body:JSON.stringify(payload)}),
  approveTerminalReportRemark: (remarkId,payload) => request(`/academic/terminal-report-remarks/${encodeURIComponent(remarkId)}/approve`,{method:'POST',body:JSON.stringify(payload)}),
  reviseBillItems: async (id, payload, key) => {
    if (!id || payload.expected_version == null || !key) throw new Error('A saved invoice, version and revision key are required.');
    // Optional-service read metadata is not accepted by the invoice revision schema.
    const revision = { ...payload, ...(Array.isArray(payload.items) ? {
      items: payload.items.map(({ service_id, serviceId, ...item }) => item),
    } : {}) };
    const response = await request(`/finance/fees/${encodeURIComponent(id)}/items`, {
      method: 'PUT', headers: { 'Idempotency-Key': key }, body: JSON.stringify(revision),
    });
    const invoice = response.invoice || response.data?.invoice;
    if (String(invoice?.id) !== String(id) || invoice?.version == null || Number(invoice.version) <= Number(payload.expected_version)) throw new Error('The server did not confirm the revised invoice and version. Refresh saved bills before retrying.');
    return response;
  },
  getFeePaymentBatches: () => request('/finance/payment-batches'),
  createFeePaymentBatch: (data, key) => request('/finance/payment-batches', { method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify(data) }),
  getReceipts: () => request('/finance/receipts'),
  createReceipt: (data, key) => request('/finance/receipts', { method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify(data) }),
  getMyChildren: () => request('/parents/me/children'),
  getStudentDashboard: () => request('/students/me/dashboard'),
  retryFinanceCreation: async (record) => {
    if (!['/finance/service-providers', '/finance/vouchers'].includes(record.endpoint)) throw new Error('Unsupported recovery operation.');
    const session = await api.getVerifiedSession();
    if (session.requiresSecondFactor) throw new Error('Complete server-side PIN verification before retrying.');
    if (session.user.id !== getAuthUser()?.id) throw new Error('Sign in as the original submitting account before retrying.');
    const current = (await listRetryOperations(record.endpoint, session.user.id)).find(item => item.key === record.key && item.fingerprint === record.fingerprint);
    if (!current) throw new Error('This operation is no longer pending for this account. Refresh recovery.');
    const payload = await recoveryPayload(current);
    return createOnce(record.endpoint, payload, { durableIdentity: true, cacheSuccess: false, replayCompleted: false });
  },
  getVerifiedSession: async () => {
    const token = getAuthToken();
    const result = await request('/auth/me');
    if (token !== getAuthToken()) throw new Error('Session changed while checking verification. Please retry.');
    if (!result?.user?.id || typeof result.requiresSecondFactor !== 'boolean') throw new Error('The backend did not return a valid session verification response.');
    return result;
  },
  verifyAdminPin: (pin, setupPassword) => api.verifySessionPin(pin, setupPassword, 'admin'),
  verifySessionPin: async (pin, setupPassword, portal = 'admin') => {
    const primaryToken = getAuthToken();
    const result = await request(setupPassword === undefined ? '/auth/verify-admin-pin' : '/auth/admin-pin', {
      method: 'POST', body: JSON.stringify(setupPassword === undefined ? { pin } : { pin, password: setupPassword }),
    });
    if (primaryToken !== getAuthToken()) throw new Error('Session changed while verifying PIN. Sign in again.');
    const token = extractAuthToken(result);
    if (!token || !result.user?.id || result.requiresSecondFactor !== false || result.user.requiresSecondFactor === true) throw new Error('The server did not confirm a fully verified session.');
    const role = result.user.role || result.user.portalRole;
    if (!sessionRoleAllowed(portal, role)) throw new Error('This account does not have access to the selected portal.');
    setAuthToken(token);
    setAuthUser({ ...result.user, role, ...(portal === 'admin' ? { adminRole: role } : {}), requiresSecondFactor: false });
    window.dispatchEvent(new Event('says_session_verified'));
    return { ...result, role };
  },
  // --- Auth & User Access ---
  login: async (credentials) => {
    // credentials: { email, password, portal }
    const payload = {
      email: credentials.email,
      username: credentials.email,
      identifier: credentials.email,
      password: credentials.password,
      portal: credentials.portal,
    };
    try {
    const res = await request('/auth/login', {
      method: 'POST',
        body: JSON.stringify(payload),
      });
      applyAuthSession(res);
      if (!extractAuthToken(res) && credentials.portal && ['admin', 'accountant'].includes(String(credentials.portal).toLowerCase())) {
        try {
          const sims = await request('/sims-auth/login', {
            method: 'POST',
            body: JSON.stringify({
              email: credentials.email,
              password: credentials.password,
            }),
          });
          applyAuthSession(sims);
          return { ...res, ...sims };
        } catch {
    return res;
        }
      }
      return res;
    } catch (err) {
      const portal = String(credentials.portal || '').toLowerCase();
      if (['admin', 'accountant', 'head_admin', 'sub_admin'].includes(portal)) {
        try {
          const sims = await request('/sims-auth/login', {
            method: 'POST',
            body: JSON.stringify({
              email: credentials.email,
              password: credentials.password,
            }),
          });
          applyAuthSession(sims);
          return sims;
        } catch {
          // keep original login error
        }
      }
      if (portal === 'teacher') {
        const demo = loginFromDemoTeacher(credentials);
        if (demo) return demo;
      }
      throw err;
    }
  },

  cardScan: async (cardData) => {
    // cardData: { cardId, portal }
    const res = await request('/auth/card-scan', {
      method: 'POST',
      body: JSON.stringify(cardData),
    });
    if (res && extractAuthToken(res)) applyAuthSession(res);
    return res;
  },

  logout: () => {
    setAuthToken(null);
    setAuthUser(null);
  },

  registerUser: async (userData) => {
    // userData: { fullName, email, phone, role, password, portal }
    const cleanEmail = (userData.email || '').trim().toLowerCase();
    const fullName = (userData.fullName || userData.full_name || userData.name || '').trim();
    const phone = (userData.phone || userData.phoneNumber || userData.phone_number || '').trim();
    const role = userData.role || userData.portal || 'parent';

    const res = await request('/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        email: cleanEmail,
        password: userData.password,
        full_name: fullName,
        fullName: fullName,
        phone_number: phone,
        phone: phone,
        phoneNumber: phone,
        role: role,
        portal: role
      }),
    });
    // Only write to localStorage when the backend API successfully confirmed registration
    if (res && extractAuthToken(res)) applyAuthSession(res);
    saveRegisteredAccount({
      id: res?.user?.id || `usr_${Date.now()}`,
      email: cleanEmail,
      password: userData.password,
      fullName: fullName,
      phone: phone,
      role: res?.user?.role || role
    });
    return res;
  },

  requestPasswordResetOtp: async ({ identifier }) => {
    return await request('/auth/forgot-password/request-otp', {
      method: 'POST',
      body: JSON.stringify({ identifier }),
    });
  },

  verifyPasswordResetOtp: async ({ identifier, otp }) => {
    return await request('/auth/forgot-password/verify-otp', {
      method: 'POST',
      body: JSON.stringify({ identifier, otp }),
    });
  },

  resetPasswordWithOtp: async ({ identifier, otp, newPassword }) => {
    const res = await request('/auth/forgot-password/reset', {
      method: 'POST',
      body: JSON.stringify({ identifier, otp, newPassword }),
    });
    // Only update credential cache when backend API confirms password reset
    try {
      const raw = localStorage.getItem('registered_accounts');
      if (raw) {
        const list = JSON.parse(raw);
        const key = (identifier || '').toLowerCase();
        if (list[key]) {
          list[key].password = newPassword;
          localStorage.setItem('registered_accounts', JSON.stringify(list));
        }
      }
    } catch (e) {}
    return res;
  },

  requestSmsOtp: async ({ phone, purpose = 'password_reset' }) => {
    return await api.requestPasswordResetOtp({ identifier: phone });
  },

  requestOtp: async (phoneData) => {
    const identifier = typeof phoneData === 'string' ? phoneData : (phoneData.phone || phoneData.identifier);
    return await api.requestPasswordResetOtp({ identifier });
  },

  verifyOtp: async (verifyData) => {
    const identifier = verifyData.phone || verifyData.identifier;
    if (verifyData.newPassword) {
      return await api.resetPasswordWithOtp({ identifier, otp: verifyData.otp, newPassword: verifyData.newPassword });
    }
    return await api.verifyPasswordResetOtp({ identifier, otp: verifyData.otp });
  },

  adminSetUserPassword: async ({ identifier, email, studentId, staffId, newPassword, role = 'student', fullName = '', adminName = 'System Administrator' }) => {
    const targetId = identifier || email || studentId || staffId;
    if (!targetId || !newPassword) {
      throw new Error('User identifier and new password are required.');
    }
    const cleanId = String(targetId).toLowerCase().trim();

    // Verify backend call succeeds before updating credentials
    const res = await request('/auth/admin/set-password', {
      method: 'POST',
      body: JSON.stringify({ identifier: cleanId, newPassword, role }),
    });

    try {
      const raw = localStorage.getItem('registered_accounts');
      const list = raw ? JSON.parse(raw) : {};

      let foundKeys = Object.keys(list).filter(k => 
        k.toLowerCase() === cleanId || 
        (list[k] && (
          (list[k].email && list[k].email.toLowerCase() === cleanId) ||
          (list[k].studentId && list[k].studentId.toLowerCase() === cleanId) ||
          (list[k].staffId && list[k].staffId.toLowerCase() === cleanId)
        ))
      );

      if (foundKeys.length > 0) {
        foundKeys.forEach(k => {
          list[k] = {
            ...list[k],
            password: newPassword,
            lastPasswordResetBy: adminName,
            lastPasswordResetAt: new Date().toLocaleString()
          };
        });
      } else {
        list[cleanId] = {
          id: `usr_${Date.now()}`,
          email: cleanId,
          password: newPassword,
          fullName: fullName || cleanId,
          role,
          lastPasswordResetBy: adminName,
          lastPasswordResetAt: new Date().toLocaleString()
        };
      }

      localStorage.setItem('registered_accounts', JSON.stringify(list));
    } catch (err) {}

    return res || { success: true, message: `System Administrator successfully updated password for user account [${cleanId}].` };
  },

  // Class teacher credentials (Super Admin issue + class-teacher sign-in)
  listClassTeacherCredentials: async () => {
    const res = await request('/auth/class-teachers');
    const rawList = Array.isArray(res)
      ? res
      : (Array.isArray(res?.credentials) ? res.credentials
        : Array.isArray(res?.class_teachers) ? res.class_teachers
        : Array.isArray(res?.data) ? res.data
        : Array.isArray(res?.items) ? res.items
        : []);
    const demoKeys = new Set(
      DEMO_CLASS_TEACHER_ACCOUNTS.flatMap((account) => [
        account.email,
        account.staffId,
        account.email.split('@')[0],
      ]).map((value) => String(value || '').trim().toLowerCase())
    );
    return rawList.map(mapClassTeacherCredential).filter((item) => {
      if (!item) return false;
      const staffId = String(item.staffId || '').trim().toLowerCase();
      if (demoKeys.has(staffId)) return false;
      if (item.passcode === 'ClassTeacher2026!') return false;
      return true;
    });
  },

  issueClassTeacherCredential: async (data) => {
    const teacherName = data.teacherName || data.teacher_name;
    const classAssigned = data.classAssigned || data.class_assigned;
    const staffId = data.staffId || data.staff_id;
    const phone = data.phone || data.phone_number || '';
    const res = await request('/auth/class-teachers', {
      method: 'POST',
      body: JSON.stringify({
        teacher_name: teacherName,
        class_assigned: classAssigned,
        main_class: data.mainClass || data.main_class || classAssigned,
        staff_id: staffId,
        passcode: data.passcode,
        phone,
        send_sms: Boolean(phone),
      }),
    });
    const record = res?.credential || res?.class_teacher || res;
    const mapped = mapClassTeacherCredential(record);
    if (mapped?.staffId) return mapped;
    return {
      id: record?.id || staffId,
      teacherName,
      classAssigned,
      staffId,
      passcode: data.passcode,
      phone,
      issuedAt: new Date().toISOString(),
      smsStatus: phone ? 'sent' : 'not_sent',
    };
  },

  loginClassTeacher: async ({ staffId, passcode }) => {
    const res = await request('/auth/class-teacher/login', {
      method: 'POST',
      body: JSON.stringify({
        staff_id: staffId,
        passcode,
        portal: 'teacher',
      }),
    });
    if (res && extractAuthToken(res)) applyAuthSession(res);
    return res;
  },

  getClassTeacherStatus: async () => {
    return await request('/auth/class-teacher/me');
  },

  verifyClassTeacherPasscode: async ({ staffId, passcode }) => {
    const res = await request('/auth/class-teacher/verify', {
      method: 'POST',
      body: JSON.stringify({
        staff_id: staffId || undefined,
        passcode,
      }),
    });
    if (res && extractAuthToken(res)) applyAuthSession(res);
    return res;
  },

  getClassTeacherDashboard: async () => {
    const res = await request('/class-teachers/dashboard');
    return mapClassTeacherDashboard(res);
  },

  // --- Health Check ---
  getHealth: async () => {
    return await request('/health');
  },

  // --- Students & Onboarding ---
  extractStudentList,

  getStudents: async (params = {}) => {
    const query = new URLSearchParams(params).toString();
    return await request(`/students${query ? `?${query}` : ''}`);
  },

  onboardStudent: async (studentData) => {
    // studentData: { fullName, dob, gender, level, classSection, guardianName, guardianEmail, guardianPhone, homeAddress, initialBilledAmount, term }
    return await createOnce('/students/onboard', studentData, { durableIdentity: true });
  },

  updateStudent: async (studentId, studentData) => {
    return await request(`/students/${studentId}`, {
      method: 'PUT',
      body: JSON.stringify(studentData),
    });
  },

  deleteStudent: async (studentId) => {
    return await request(`/students/${studentId}`, {
      method: 'DELETE',
    });
  },

  // Proposed backend contract; not yet listed in the deployed OpenAPI schema.
  // Never call commit until an administrator has reviewed the backend preview.
  previewStudentMerge: async ({ canonicalStudentId, duplicateStudentIds }) => {
    const identities = studentMergeIdentities(canonicalStudentId, duplicateStudentIds);
    return request('/students/merges/preview', { method: 'POST', body: JSON.stringify(identities) });
  },
  commitStudentMerge: async ({ canonicalStudentId, duplicateStudentIds, previewToken, reason }) => {
    const identities = studentMergeIdentities(canonicalStudentId, duplicateStudentIds);
    if (!previewToken || !String(reason || '').trim()) throw new Error('A reviewed backend preview and merge reason are required.');
    const payload = { ...identities, preview_token: previewToken, reason: reason.trim() };
    return request('/students/merges', { method: 'POST', headers: { 'Idempotency-Key': await stableBillKey(payload) }, body: JSON.stringify(payload) });
  },

  // --- Attendance & SMS Alerts ---
  recordAttendanceScan: async (scanData) => {
    // Backend wire contract: { identifier, scan_type: check_in|check_out, send_sms }
    return await request('/attendance/scan', {
      method: 'POST',
      body: JSON.stringify(scanData),
    });
  },

  getAttendance: async (params = {}) => {
    const query = new URLSearchParams(params).toString();
    return await request(`/attendance${query ? `?${query}` : ''}`);
  },

  getAttendanceLogs: async (params = {}) => {
    const query = new URLSearchParams(params).toString();
    return request(`/attendance/logs${query ? `?${query}` : ''}`);
  },

  submitRollCall: async (rollCallData) => {
    // rollCallData: { date, class_level, records: [{ student_id, status }], sendSmsForAbsence }
    return await request('/attendance/roll-call', {
      method: 'POST',
      body: JSON.stringify(rollCallData),
    });
  },

  notifyAbsentGuardians: async (data) => {
    return await request('/attendance/notify-absent', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  notifyAbsent: async (data) => {
    return await request('/attendance/notify-absent', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  sendDirectSms: (data) => api.sendSms(data),
  getSmsBalance: async () => {
    const raw = await request('/attendance/sms-balance');
    const balance = raw.data || raw;
    if (balance.amount == null || !Number.isFinite(Number(balance.amount))) throw new Error('SMS balance is unavailable.');
    return balance;
  },
  sendSms: async ({ recipientPhone, messageText, senderId }) => {
    const phone = String(recipientPhone || '').replace(/[\s()-]/g, '').replace(/^\+/, '').replace(/^0/, '233');
    if (!/^\d{10,15}$/.test(phone) || !String(messageText || '').trim()) throw new Error('A valid phone number and message are required.');
    const result = await request('/attendance/send-sms', {
      method: 'POST', body: JSON.stringify({ recipientPhone: phone, messageText, senderId }),
    });
    const message = result.data || result;
    if (!message.id || !['queued', 'sent', 'delivered'].includes(message.status)) throw new Error('The server did not return a trackable SMS request.');
    return message;
  },

  // --- Finance & Fees ---
  getFees: async (params = {}) => {
    const query = new URLSearchParams(params).toString();
    const raw = await request(`/finance/fees${query ? `?${query}` : ''}`);
    const valid = value => Array.isArray(value) || Boolean(value && typeof value === 'object' && (['fees', 'student_fees', 'studentFees', 'ledgers', 'accounts', 'records', 'items', 'results', 'bills'].some(key => Array.isArray(value[key])) || (value.data && valid(value.data))));
    if (!valid(raw)) throw new Error('The Accounts API returned an invalid fee list. No records were replaced.');
    return raw;
  },

  recordFeePayment: async (feeId, paymentData) => {
    if (import.meta.env?.VITE_ENABLE_PAYMENT_ALLOCATIONS !== 'true') throw new Error('Structured payment allocations are disabled pending deployed backend verification.');
    const { paidAmount, paymentMethod, paymentDate, transactionRef, idempotencyKey } = paymentData;
    const notes = String(paymentData.notes || '').includes('Payment account breakdown:')
      ? paymentData.notes
      : allocationNotes(paymentData.notes, paymentData.allocations);
    // This structured contract is gated until backend allocations are verified.
    // Keep the readable breakdown in notes for receipts alongside the ledger rows.
    const payload = { payerName: paymentData.payerName?.trim(), paidAmount: Number(paidAmount).toFixed(2), paymentMethod, paymentDate, transactionRef, notes, idempotencyKey, allocations: paymentData.allocations.map(line => ({ accountCode: line.accountCode, amount: Number(line.amount).toFixed(2) })) };
    // A stable idempotency key prevents duplicate ledger entries on retry.
    return await request(`/finance/fees/${encodeURIComponent(feeId)}/pay`, {
      method: 'POST',
      headers: { 'Idempotency-Key': paymentData.idempotencyKey },
      body: JSON.stringify(payload),
    });
  },

  reconcileFeePayment: (feeId, key) => request(`/finance/fees/${encodeURIComponent(feeId)}/payments/by-idempotency-key`, { headers: { 'Idempotency-Key': key } }),

  sendSingleFeeOwingReminder: async (feeId, data = {}) => {
    return await request(`/finance/fees/${feeId}/remind-owing`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  broadcastOwingReminders: async (data = {}) => {
    return await request('/finance/remind-owing', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  sendFeeReminderMessage: async (data) => {
    return await request('/finance/remind', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  sendFeeReminder: async (reminderData) => {
    return await request('/finance/remind', {
      method: 'POST',
      body: JSON.stringify(reminderData),
    });
  },

  // --- Admissions & Applications ---
  submitApplication: async (appData) => {
    // appData: { learner_name, guardian_name, contact_email, contact_phone, applying_level, form_data }
    return await createOnce('/admissions/applications', appData, { multipart: true, durableIdentity: true });
  },

  getApplications: async (params = {}) => {
    const query = new URLSearchParams(params).toString();
    return await request(`/admissions/applications${query ? `?${query}` : ''}`);
  },

  getApplicationsPage: async (params = {}) => {
    const query = new URLSearchParams(params).toString();
    const { data, totalCount } = await request(`/admissions/applications${query ? `?${query}` : ''}`, { includeResponseMetadata: true });
    const rawTotal = totalCount ?? data?.total;
    const total = rawTotal != null && String(rawTotal).trim() !== '' && Number.isSafeInteger(Number(rawTotal)) && Number(rawTotal) >= 0 ? Number(rawTotal) : null;
    return { data, total };
  },

  getAllApplications: async (params = {}) => {
    const limit = 500;
    let page = 1, total = null;
    const records = new Map();
    while (true) {
      const result = await api.getApplicationsPage({ ...params, page, limit });
      if (result.total != null) total = result.total;
      let data = result.data;
      while (data && !Array.isArray(data) && typeof data === 'object') {
        const next = ['applications', 'records', 'results', 'items', 'data'].map(key => data[key]).find(value => Array.isArray(value) || (value && typeof value === 'object'));
        if (!next) throw new Error('Applications returned an unsupported list response.');
        data = next;
      }
      if (!Array.isArray(data)) throw new Error('Applications returned an unsupported list response.');
      const previousSize = records.size;
      for (const record of data) {
        const id = record.id || record.application_id || record.uuid || record._id;
        if (!id) throw new Error('An application is missing its database identity.');
        records.set(String(id), record);
      }
      if (total != null && records.size >= total) break;
      if (!data.length) {
        if (total != null && records.size < total) throw new Error('The applications list is incomplete. Refresh to retry.');
        break;
      }
      if (records.size === previousSize) throw new Error('The applications service repeated a page. Refresh to retry.');
      if (total == null && data.length < limit) break;
      page++;
    }
    return { data: [...records.values()], total };
  },

  updateApplicationStatus: async (applicationId, statusData) => {
    // statusData: { status, office_use_notes }
    return await request(`/admissions/applications/${applicationId}/status`, {
      method: 'PATCH',
      body: JSON.stringify(statusData),
    });
  },

  enrollApplication: async (applicationId, payload = {}) => {
    return createOnce(`/admissions/applications/${encodeURIComponent(applicationId)}/enroll`, payload, { durableIdentity: true });
  },

  updateApplication: async (applicationId, applicationData) => {
    const learnerName = (applicationData.firstName || applicationData.surname)
      ? `${applicationData.firstName || ''} ${applicationData.surname || ''}`.trim()
      : applicationData.learner || applicationData.learner_name;
    const enteredGuardian = (value) => {
      const text = String(value || '').trim();
      if (!text || /^(parent\/guardian|parent|guardian|n\/a|na|—|-)$/i.test(text)) return '';
      return text;
    };
    const guardianName = [applicationData.fatherName, applicationData.motherName].map(enteredGuardian).filter(Boolean).join(' / ')
      || enteredGuardian(applicationData.guardianName)
      || enteredGuardian(applicationData.guardian)
      || enteredGuardian(applicationData.guardian_name);
    const contactEmail = enteredGuardian(applicationData.fatherEmail) || enteredGuardian(applicationData.motherEmail);
    const contactPhone = applicationData.fatherPhone || applicationData.phone || applicationData.contact_phone;
    const applyingLevel = applicationData.applyingClass || applicationData.level || applicationData.applying_level;

    const payload = {
      learner_name: learnerName,
      guardian_name: guardianName,
      contact_email: contactEmail,
      contact_phone: contactPhone,
      applying_level: applyingLevel,
      status: applicationData.status,
      form_data: {
        ...applicationData,
        id: applicationId,
      }
    };

    return await request(`/admissions/applications/${applicationId}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  deleteApplication: async (applicationId) => {
    return await request(`/admissions/applications/${applicationId}`, {
      method: 'DELETE',
    });
  },

  // --- Academic Reports & Requests ---
  getReportRequests: async () => {
    return await request('/reports/requests');
  },

  createReportRequest: async (reportData) => {
    // reportData: { child, semester, note }
    return await request('/reports/requests', {
      method: 'POST',
      body: JSON.stringify(reportData),
    });
  },

  uploadReport: async (requestId, file) => {
    const formData = new FormData();
    formData.append('requestId', requestId);
    formData.append('file', file);
    return await request('/reports/upload', {
      method: 'POST',
      body: formData,
    });
  },

  // --- Academic Results ---
  getResults: async (params = {}) => {
    const query = new URLSearchParams(params).toString();
    const raw = await request(`/results${query ? `?${query}` : ''}`);
    const data = raw.data || raw;
    const rows = Array.isArray(data) ? data : data.results || data.items;
    if (!Array.isArray(rows)) throw new Error('The results API did not return a valid result list.');
    return rows;
  },

  // --- Timetables ---
  getTimetableWorkspace: async () => validateTimetableWorkspace(await request('/timetables/workspace')),
  saveTimetableDraft: async (workspace) => validateTimetableWorkspace(await request('/timetables/workspace', {
    method: 'PUT',
    body: JSON.stringify({ id: workspace.id, revision: workspace.revision, entries: workspace.entries }),
  })),
  publishTimetable: async (workspace) => {
    const saved = validateTimetableWorkspace(await request('/timetables/workspace/publish', {
      method: 'POST',
      headers: { 'Idempotency-Key': `timetable-${workspace.id}-${workspace.revision}` },
      body: JSON.stringify({ id: workspace.id, revision: workspace.revision }),
    }));
    if (saved.published_revision !== workspace.revision) throw new Error('The backend did not confirm publication of this revision. Refresh before retrying.');
    return saved;
  },
  getPublishedTimetable: async (studentId) => validatePublishedTimetable(await request(`/timetables/published${studentId ? `?student_id=${encodeURIComponent(studentId)}` : ''}`)),
  getTimetables: async (params = {}) => {
    const query = new URLSearchParams(params).toString();
    return await request(`/timetables${query ? `?${query}` : ''}`);
  },

  // --- Assignments ---
  getAssignments: async (params = {}) => {
    const query = new URLSearchParams(params).toString();
    return await request(`/assignments${query ? `?${query}` : ''}`);
  },

  createAssignment: async (assignmentData) => {
    // assignmentData: { title, instructions, audience, due_date }
    return await request('/assignments', {
      method: 'POST',
      body: JSON.stringify(assignmentData),
    });
  },

  // --- Incidents & Safeguarding ---
  getIncidents: async (params = {}) => {
    const query = new URLSearchParams(params).toString();
    return await request(`/incidents${query ? `?${query}` : ''}`);
  },

  createIncident: async (incidentData) => {
    // incidentData: { category, person, severity, status }
    return await request('/incidents', {
      method: 'POST',
      body: JSON.stringify(incidentData),
    });
  },

  // --- Asset Tasks ---
  getAssetTasks: async (params = {}) => {
    const query = new URLSearchParams(params).toString();
    return await request(`/asset-tasks${query ? `?${query}` : ''}`);
  },

  // --- Messages & Announcements ---
  getMessages: async () => {
    return await request('/messages');
  },

  sendMessage: async (messageData) => {
    // messageData: { recipient_role, recipient_name, recipient_email, student_name, subject, body }
    return await request('/messages', {
      method: 'POST',
      body: JSON.stringify(messageData),
    });
  },

  // --- Bus Tracking & Telemetry ---
  getBusRoutes: async () => {
    return await request('/bus/routes');
  },

  updateBusTelemetry: async (telemetryData) => {
    // telemetryData: { routeId, lat, lng, speed }
    return await request('/bus/telemetry', {
      method: 'POST',
      body: JSON.stringify(telemetryData),
    });
  },

  // --- Staff & Teacher Directory ---
  getStaff: async () => {
    return await request('/staff');
  },

  createStaff: async (staffData) => {
    const isClassTeacher = staffData.teacherDesignation === 'class_teacher'
      || staffData.teacher_designation === 'class_teacher'
      || staffData.role === 'class_teacher'
      || staffData.role === 'Class Teacher';
    const payload = {
      ...staffProfilePayload(staffData),
      ...(staffData.subject && staffData.classAssigned ? { teaching_assignments: staffData.subject.split(',').map(subject => ({ subject: subject.trim(), class_level: staffData.classAssigned })).filter(item => item.subject) } : {}),
      name: staffData.name || staffData.fullName || staffData.full_name,
      staff_id: staffData.staffId || staffData.staff_id || staffData.staff_code,
      role: isClassTeacher ? 'Class Teacher' : (staffData.role || 'Subject Teacher'),
      teacher_designation: isClassTeacher ? 'class_teacher' : (staffData.teacher_designation || staffData.teacherDesignation),
      is_class_teacher: isClassTeacher || undefined,
      status: staffData.status || 'Active',
      is_active: staffData.status !== 'Offboarded',
    };
    Object.keys(payload).forEach(k => payload[k] === undefined && delete payload[k]);
    return await request('/staff', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateStaff: async (id, staffData) => {
    return await request(`/staff/${id}`, {
      method: 'PUT',
      body: JSON.stringify(staffProfilePayload(staffData)),
    });
  },

  offboardStaff: async (id) => {
    return await request(`/staff/${id}/offboard`, {
      method: 'POST',
      body: JSON.stringify({ status: 'Offboarded', is_active: false }),
    });
  },

  reactivateStaff: async (id) => {
    return await request(`/staff/${id}/reactivate`, {
      method: 'POST',
      body: JSON.stringify({ status: 'Active', is_active: true }),
    });
  },

  deleteStaff: async (id) => {
    return await request(`/staff/${id}`, {
      method: 'DELETE',
    });
  },

  // --- Defined Fee Bills ---
  getDefinedBills: async () => {
    return await request('/finance/bills');
  },

  createDefinedBill: async (billData) => {
    return await request('/finance/bills', {
      method: 'POST',
      body: JSON.stringify(billData),
    });
  },

  deleteDefinedBill: async (id) => {
    return await request(`/finance/bills/${id}`, {
      method: 'DELETE',
    });
  },

  // --- Standard Finance Payment Voucher Endpoints (/finance/vouchers) ---
  normalizePaymentVoucherPayload: (pvData = {}) => {
    // 1. Payee Name (required string, min 2 chars)
    let payeeName = (
      pvData.payee_name ||
      pvData.provider ||
      pvData.payee ||
      'General Vendor'
    ).toString().trim();
    if (payeeName.length < 2) payeeName = 'General Vendor';

    // 2. Department (required string, min 2 chars)
    let department = (
      pvData.department ||
      'Administration'
    ).toString().trim();
    if (department.length < 2) department = 'Administration';

    // 3. Description (required string, min 3 chars)
    let description = (
      pvData.description ||
      pvData.particulars ||
      'Expenditure Payment Voucher'
    ).toString().trim();
    if (description.length < 3) description = `${description} - PV`;

    // 4. Payment Mode (required string, min 2 chars)
    let paymentMode = (
      pvData.payment_mode ||
      pvData.paymentMode ||
      pvData.mode ||
      'Cash'
    ).toString().trim();
    if (paymentMode.length < 2) paymentMode = 'Cash';

    // Parse pure numbers (remove '$', 'GHS', commas, etc.)
    const parseNum = (val) => {
      if (val === null || val === undefined || val === '') return null;
      if (typeof val === 'number') return isNaN(val) ? null : val;
      const cleaned = String(val).replace(/[^0-9.-]/g, '');
      const num = parseFloat(cleaned);
      return isNaN(num) ? null : num;
    };

    let rawQty = parseNum(pvData.quantity ?? pvData.qty);
    let rawUnitCost = parseNum(pvData.unit_cost ?? pvData.costPerItem ?? pvData.cost);
    let rawAmount = parseNum(pvData.amount ?? pvData.total_amount ?? pvData.total ?? pvData.grandTotal);

    if (rawQty !== null && (!Number.isInteger(rawQty) || rawQty <= 0)) throw new Error('Voucher quantity must be a positive whole number.');
    if ([rawUnitCost, rawAmount].some(value => value !== null && (!Number.isFinite(value) || value < 0))) throw new Error('Voucher amounts must be finite, non-negative numbers.');
    let quantity = rawQty ?? 1;
    let unitCost = rawUnitCost !== null ? Number(rawUnitCost.toFixed(2)) : null;
    let amount = rawAmount !== null ? Number(rawAmount.toFixed(2)) : null;
    if (amount !== null && unitCost !== null) {
      if (Math.round(quantity * unitCost * 100) !== Math.round(amount * 100)) {
        throw new Error('Voucher amount must exactly match quantity × unit cost. For an aggregate voucher use quantity 1 and unit cost equal to the total.');
      }
    } else if (amount !== null) {
      quantity = 1;
      unitCost = amount;
    } else if (unitCost !== null) {
      amount = Number((quantity * unitCost).toFixed(2));
    } else {
      throw new Error('Enter a voucher amount or unit cost.');
    }
    const providerIds = [pvData.payee_id, pvData.provider_id, pvData.providerId].filter(Boolean);
    if (new Set(providerIds).size > 1) throw new Error('Provider identifiers must refer to the same saved provider.');

    const lineProviders = voucherProviders(pvData.items);
    const multipleProviders = lineProviders.length > 1;
    return {
      payee_name: multipleProviders ? 'Multiple providers' : payeeName,
      department: department,
      description: description,
      payment_mode: paymentMode,
      quantity,
      unit_cost: unitCost,
      amount,
      pv_number: pvData.pv_number || pvData.pvNo || undefined,
      requisitionNo: pvData.requisitionNo || pvData.requisition_no || null,
      payee_id: multipleProviders ? null : providerIds[0] || null,
      date_prepared: pvData.date_prepared || pvData.datePrepared || new Date().toISOString().split('T')[0],
      valued_date: pvData.valued_date || pvData.valuedDate || pvData.date_prepared || pvData.datePrepared || new Date().toISOString().split('T')[0],
      expense_account_code: pvData.expense_account_code || '5000-EXPENSE',
      expense_account_name: pvData.expense_account_name || 'Operating Expenses',
      items: Array.isArray(pvData.items) && pvData.items.length
        ? pvData.items.map((it) => ({
            description: it.description || it.particulars || description,
            quantity: Number(it.qty || it.quantity) || 1,
            unit_cost: Number(it.costPerItem || it.unit_cost || it.cost) || 0,
            amount: Number(it.totalAmount || it.total || it.amount) || 0,
            payee_name: it.provider || it.payee_name || payeeName,
            payee_id: it.providerId || it.payee_id || (multipleProviders ? null : providerIds[0]) || null,
          }))
        : undefined,
    };
  },

  createPaymentVoucher: async (pvData) => {
    const payload = api.normalizePaymentVoucherPayload(pvData);
    const providers = voucherProviders(payload.items);
    const multipleProviders = providers.length > 1;
    if ((payload.items?.length && providers.some(provider => !provider.id)) || (!multipleProviders && !payload.payee_id) || !Number.isFinite(payload.amount) || payload.amount <= 0) throw new Error('Select a saved provider for every item and enter a positive voucher amount.');
    if (multipleProviders) {
      let supported = false;
      try { supported = supportsVoucherItemProviders(await request('/openapi.json')); } catch { /* No write until the server contract can be verified. */ }
      if (!supported) throw new Error('Multi-provider voucher support is required on the payment service. Your items are still here; nothing was submitted. Ask the backend developer to enable item-level payees.');
    }
    return createOnce('/finance/vouchers', payload, { durableIdentity: true, cacheSuccess: false, replayCompleted: false });
  },
  createVoucher: async (pvData) => api.createPaymentVoucher(pvData),

  extractPaymentVoucherList: (raw) => {
    if (Array.isArray(raw)) return raw;
    if (!raw || typeof raw !== 'object') return [];
    for (const key of ['vouchers', 'payment_vouchers', 'paymentVouchers', 'data', 'records', 'items', 'results']) {
      if (Array.isArray(raw[key])) return raw[key];
    }
    if (raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data)) {
      return api.extractPaymentVoucherList(raw.data);
    }
    return [];
  },

  isApiDisbursedVoucher: (p = {}) => {
    const s = String(p.status || '').toLowerCase().trim();
    return s === 'disbursed' || s === 'paid' || s.includes('disburs') || s.includes('settled')
      || Boolean(p.disbursed_at || p.disbursedAt || p.disbursed_by || p.disbursedBy);
  },

  getPaymentVouchers: async (params = {}) => {
    const fetchList = async (endpoint) => api.extractPaymentVoucherList(await request(endpoint));
    let list = [];
    try {
      list = await fetchList('/finance/vouchers');
    } catch (e) {
      if (![404, 405].includes(e.status)) throw e;
      try {
        list = await fetchList('/finance/pv');
      } catch (e2) {
        throw e2;
      }
    }

    const wanted = params.status ? String(params.status).trim().toUpperCase() : '';
    if (!wanted) return list;

    const matchesStatus = (p) => {
      const s = String(p.status || '').toUpperCase();
      if (wanted === 'DISBURSED') return api.isApiDisbursedVoucher(p) || s === 'PAID';
      return s === wanted;
    };

    let filtered = list.filter(matchesStatus);
    if (wanted === 'DISBURSED' && filtered.length === 0) {
      const extraEndpoints = [
        '/finance/vouchers?status=DISBURSED',
        '/finance/vouchers?status=disbursed',
        '/finance/vouchers/disbursed',
        '/finance/pv?status=DISBURSED',
      ];
      for (const endpoint of extraEndpoints) {
        try {
          const extra = await fetchList(endpoint);
          const extraDisbursed = extra.filter(matchesStatus);
          if (extraDisbursed.length) {
            filtered = extraDisbursed;
            break;
          }
        } catch (_) {}
      }
    }
    return filtered;
  },
  getVouchers: async (params) => api.getPaymentVouchers(params),

  getDisbursedPaymentVouchers: async () => {
    const batches = await Promise.allSettled([
      request('/finance/vouchers?status=DISBURSED'),
      request('/finance/vouchers?status=disbursed'),
      request('/finance/vouchers/disbursed'),
      request('/finance/vouchers'),
      request('/finance/pv'),
    ]);
    const merged = [];
    const seen = new Set();
    for (const result of batches) {
      if (result.status !== 'fulfilled') continue;
      for (const row of api.extractPaymentVoucherList(result.value)) {
        if (!hasConfirmedPayment(row)) continue;
        const key = String(row.id || row.pv_number || row.pvNo || '').toLowerCase();
        if (!key || seen.has(key)) continue;
        seen.add(key);
        merged.push(row);
      }
    }
    return merged;
  },

  getPaymentVoucherById: async (pvId) => {
    try {
      return await request(`/finance/vouchers/${pvId}`);
    } catch (e) {
      if (![404, 405].includes(e.status)) throw e;
      return await request(`/finance/pv/${pvId}`);
    }
  },
  getVoucherById: async (pvId) => api.getPaymentVoucherById(pvId),

  preAuditPaymentVoucher: async (pvId, auditData = {}) => {
    try {
      return await request(`/finance/vouchers/${pvId}/pre-audit`, {
        method: 'POST',
        body: JSON.stringify(auditData),
      });
    } catch (e) {
      if (![404, 405].includes(e.status)) throw e;
      return await request(`/finance/pv/${pvId}/pre-audit`, {
        method: 'POST',
        body: JSON.stringify(auditData),
      });
    }
  },
  preAuditVoucher: async (pvId, auditData) => api.preAuditPaymentVoucher(pvId, auditData),

  approvePaymentVoucher: async (pvId, approvalData = {}) => {
    try {
      return await request(`/finance/vouchers/${pvId}/approve`, {
        method: 'POST',
        body: JSON.stringify(approvalData),
      });
    } catch (e) {
      if (![404, 405].includes(e.status)) throw e;
      return await request(`/finance/pv/${pvId}/approve`, {
        method: 'POST',
        body: JSON.stringify(approvalData),
      });
    }
  },
  approveVoucher: async (pvId, approvalData) => api.approvePaymentVoucher(pvId, approvalData),

  updatePaymentVoucherStatus: async (pvId, statusData) => {
    try {
      return await request(`/finance/vouchers/${pvId}/status`, {
        method: 'PATCH',
        body: JSON.stringify(statusData),
      });
    } catch (e) {
      if (![404, 405].includes(e.status)) throw e;
      return await request(`/finance/pv/${pvId}/status`, {
        method: 'PATCH',
        body: JSON.stringify(statusData),
      });
    }
  },


  updatePaymentVoucherItem: async (pvId, itemId, itemData = {}) => {
    return await request(`/finance/vouchers/${pvId}/items/${itemId}`, {
      method: 'PATCH',
      body: JSON.stringify(itemData),
    });
  },

  reviewPaymentVoucher: async (id, data) => {
    if (data.items?.length > 1) {
      let raw = await api.getPaymentVoucherById(id);
      let voucher = raw.voucher || raw.data?.voucher || raw.data || raw;
      if (voucher.item_reconciliation_required) throw new Error('This voucher requires audited reconciliation before item authorization.');
      if (!['PRE_AUDITED','APPROVED'].includes(String(voucher.status).toUpperCase())) {
        raw = await api.preAuditPaymentVoucher(id,{decision:'approve',audit_notes:data.remarks || ''});
        voucher = raw.voucher || raw.data?.voucher || raw.data || raw;
      }
      for (const item of data.items) {
        const status = String(item.status).toLowerCase();
        const decision = ['validated','approved'].includes(status) ? 'approve' : ['declined','rejected'].includes(status) ? 'decline' : null;
        if (!decision) continue;
        const current = voucher.items?.find(row => String(row.id) === String(item.id));
        if (!isUuid(current?.id)) throw new Error('Saved item UUIDs are required for authorization.');
        if ((decision==='approve' && ['APPROVED','VALIDATED'].includes(String(current.status).toUpperCase())) || (decision==='decline' && ['DECLINED','REJECTED'].includes(String(current.status).toUpperCase()))) continue;
        const notes = item.auditRemarks || data.remarks || '';
        if (decision==='decline' && !notes.trim()) throw new Error('Declining an item requires notes.');
        raw = await api.authorizePaymentVoucherItem(id,current.id,{decision,version:voucher.version,notes});
        voucher = raw.voucher || raw.data?.voucher;
      }
      return {voucher};
    }
    const action = String(data.action || '').toLowerCase();
    const approve = ['validated', 'approved', 'pre-audited & approved', 'pre-audit approve pv'].includes(action);
    const reject = ['declined', 'rejected'].includes(action);
    if (!approve && !reject) throw new Error('This backend supports voucher approval or rejection. Other and mixed-line decisions require backend support.');
    const items = data.items || [];
    const decisionFor = value => ['validated', 'approved'].includes(String(value).toLowerCase()) ? 'approve' : ['declined', 'rejected'].includes(String(value).toLowerCase()) ? 'reject' : 'pending';
    if (items.some(item => decisionFor(item.status) !== (approve ? 'approve' : 'reject'))) throw new Error('Mixed line decisions require backend support; review the complete voucher consistently.');
    const raw = await api.getPaymentVoucherById(id);
    const voucher = raw.voucher || raw.data || raw;
    const status = String(voucher.status || '').toUpperCase();
    if (approve && status === 'APPROVED') return raw;
    if (reject && status === 'REJECTED') return raw;
    if (['DISBURSED', 'PAID'].includes(status)) throw new Error('A paid voucher cannot be reviewed again.');
    if (status !== 'PRE_AUDITED' || reject) {
      const audited = await api.preAuditPaymentVoucher(id, { decision: approve ? 'approve' : 'reject', audit_notes: data.remarks || '' });
      if (reject) return audited;
    }
    return api.approvePaymentVoucher(id, { approval_notes: data.remarks || '' });
  },

  getPaymentAccounts: () => request('/finance/payment-accounts'),
  createPaymentAccount: (account) => request('/finance/payment-accounts', { method: 'POST', body: JSON.stringify(account) }),
  getItemPaymentByKey: (pvId, itemId, key) => request(`/finance/vouchers/${encodeURIComponent(pvId)}/items/${encodeURIComponent(itemId)}/payments/by-idempotency-key?idempotency_key=${encodeURIComponent(key)}`),
  getItemPayment: (pvId, itemId, paymentId) => request(`/finance/vouchers/${encodeURIComponent(pvId)}/items/${encodeURIComponent(itemId)}/payments/${encodeURIComponent(paymentId)}`),
  authorizePaymentVoucherItem: async (pvId, itemId, input) => {
    const endpoint = `/finance/vouchers/${encodeURIComponent(pvId)}/items/${encodeURIComponent(itemId)}/authorize`;
    const actor = getAuthUser()?.id || getAuthToken();
    const unresolved = (await listRetryOperations(endpoint,actor)).find(row => row.state === 'pending');
    if (unresolved) {
      const original = await recoveryPayload(unresolved);
      if (original.decision !== input.decision || original.notes !== input.notes) throw new Error('Retry the original item decision and notes before changing them.');
      input = original;
    }
    return createOnce(endpoint,input,{durableIdentity:true,cacheSuccess:false});
  },
  disbursePaymentVoucherItem: async (pvId, itemId, details, idempotencyKey) => {
    if (!idempotencyKey) throw new Error('A saved retry key is required for this item payment.');
    if (getAuthUser()?.requiresSecondFactor === true) throw new Error('Complete PIN verification before disbursement.');
    return request(`/finance/vouchers/${encodeURIComponent(pvId)}/items/${encodeURIComponent(itemId)}/disburse`, {
      method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify(details),
    });
  },

  disbursePaymentVoucher: async (pvId, disburseData = {}) => {
    return await request(`/finance/vouchers/${pvId}/disburse`, {
      headers: { 'Idempotency-Key': disburseData.idempotencyKey },
      method: 'POST',
      body: JSON.stringify(disburseData),
    });
  },
  disburseVoucher: async (pvId, disburseData) => api.disbursePaymentVoucher(pvId, disburseData),

  getPaymentVoucherPdf: (pvId) => {
    return `${API_BASE_URL}/finance/vouchers/${pvId}/pdf`;
  },
  getVoucherPdf: (pvId) => api.getPaymentVoucherPdf(pvId),

  // --- Voucher Admin / Correction Endpoints (/finance/vouchers or /voucher-admin) ---
  correctPaymentVoucher: async (voucherId, correctionData) => {
    try {
      return await request(`/finance/vouchers/${voucherId}`, {
        method: 'PATCH',
        body: JSON.stringify(correctionData),
      });
    } catch (e) {
      return await request(`/voucher-admin/vouchers/${voucherId}`, {
        method: 'PATCH',
        body: JSON.stringify(correctionData),
      });
    }
  },
  correctVoucher: async (voucherId, correctionData) => api.correctPaymentVoucher(voucherId, correctionData),

  getPaymentVoucherHistory: async (voucherId) => {
    try {
      return await request(`/finance/vouchers/${voucherId}/history`);
    } catch (e) {
      return await request(`/voucher-admin/vouchers/${voucherId}/history`);
    }
  },
  getVoucherHistory: async (voucherId) => api.getPaymentVoucherHistory(voucherId),

  updatePaymentVoucher: async (pvId, pvData) => {
    try {
      return await request(`/finance/vouchers/${pvId}`, {
        method: 'PATCH',
        body: JSON.stringify(pvData),
      });
    } catch (e) {
      return await request(`/finance/pv/${pvId}`, {
        method: 'PUT',
        body: JSON.stringify(pvData),
      });
    }
  },

  batchActionPaymentVouchers: async (batchData) => {
    return await request('/finance/pv/batch-action', {
      method: 'POST',
      body: JSON.stringify(batchData),
    });
  },

  reversePaymentVoucher: async (pvId) => {
    return await request(`/finance/pv/${pvId}/reverse`, {
      method: 'POST',
    });
  },

  // --- Service Providers / Vendors ---
  getServiceProviders: async () => {
    return await request('/finance/service-providers');
  },

  createServiceProvider: async (providerData) => {
    const payload = { name: String(providerData.name || '').trim(), phone: String(providerData.phone || providerData.telephone || '').trim() || null, email: String(providerData.email || '').trim() || null, address: String(providerData.address || '').trim() || null };
    if (!payload.name) throw new Error('Enter the service provider name.');
    return createOnce('/finance/service-providers', payload, { durableIdentity: true, cacheSuccess: false, replayCompleted: false });
  },

  updateServiceProvider: async (id, providerData) => {
    return await request(`/finance/service-providers/${id}`, {
      method: 'PUT',
      body: JSON.stringify(providerData),
    });
  },

  deleteServiceProvider: async (id) => {
    return await request(`/finance/service-providers/${id}`, {
      method: 'DELETE',
    });
  },

  // --- Timetables ---
  createTimetableEntry: async (entryData) => {
    return await request('/timetables', {
      method: 'POST',
      body: JSON.stringify(entryData),
    });
  },

  // --- Academic Results ---
  recordResult: async (resultData) => {
    return await request('/results', {
      method: 'POST',
      body: JSON.stringify(resultData),
    });
  },

  updateResultStatus: async (id, statusData) => {
    return await request(`/results/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify(statusData),
    });
  },

  // --- Asset Tasks ---
  createAssetTask: async (taskData) => {
    return await request('/asset-tasks', {
      method: 'POST',
      body: JSON.stringify(taskData),
    });
  },

  // --- User Access Control (Admin-only user management) ---
  sendUserCredentialsSms: async (userData) => {
    const phone = String(userData.phone || userData.phone_number || '').trim();
    if (!phone) return { status: 'not_requested' };
    const portal = ['teacher', 'class_teacher', 'preschool_teacher'].includes(userData.role)
      ? 'teacher' : (['student', 'parent', 'accountant'].includes(userData.role) ? userData.role : 'admin');
    const messageText = [
      `REMALJ Carewell: Hello ${userData.fullName}, your account has been created.`,
      `Login email: ${userData.email}`,
      `Password: ${userData.password}`,
      `Portal: ${window.location.origin}/${portal}`,
      'Keep these credentials private and change your password after signing in.',
    ].join('\n');
    return api.sendSms({ recipientPhone: phone, messageText, senderId: 'RCIS' });
  },

  getUsers: async (params = {}) => {
    const query = new URLSearchParams(params).toString();
    return await request(`/users${query ? `?${query}` : ''}`);
  },

  createUserAccount: async (userData) => {
    // POST /api/v1/users — exact schema from API docs
    // Class teacher is stored as role=teacher + teacher_designation=class_teacher
    const fullName = (userData.fullName || userData.full_name || userData.name || '').trim();
    const email    = (userData.email || '').trim().toLowerCase();
    const phone    = requireUacPhone(userData.phone || userData.phone_number);
    const uiRole   = userData.role || 'teacher';
    const isClassTeacher = uiRole === 'class_teacher'
      || userData.teacherDesignation === 'class_teacher'
      || userData.teacher_designation === 'class_teacher';
    const role = isClassTeacher ? 'teacher' : uiRole;
    const mainClass = isClassTeacher
      ? String(userData.mainClass || userData.main_class || '').trim() || undefined
      : undefined;
    const classAssigned = mainClass || userData.classLevel || userData.class_level || userData.assignedClass || userData.class_assigned || undefined;
    const subClass = userData.subClass || userData.sub_class || undefined;

    const payload = {
      email,
      username:     userData.username || email.split('@')[0],
      password:     userData.password,
      full_name:    fullName,
      name:         fullName,
      role,
      phone_number: phone,
      phone,
      card_id:      userData.cardId   || userData.card_id   || undefined,
      photo_url:    userData.photoUrl || userData.photo_url || undefined,
      is_active:    userData.status !== 'Suspended',
      status:       userData.status || 'Active',
      staff_code:   userData.staffId || userData.staff_id || undefined,
      student_code: userData.studentId || userData.student_id || undefined,
      department:   userData.department || undefined,
      designation:  isClassTeacher ? 'class_teacher' : (userData.designation || undefined),
      assigned_class: classAssigned,
      class_assigned: classAssigned,
      main_class:   mainClass,
      mainClass,
      sub_class:    subClass,
    };

    if (isClassTeacher) {
      payload.teacher_designation = 'class_teacher';
      payload.teacherDesignation = 'class_teacher';
      payload.is_class_teacher = true;
      payload.requires_class_teacher_passcode = false;
    }

    // Strip undefined fields so the backend validator doesn't reject them
    Object.keys(payload).forEach(k => payload[k] === undefined && delete payload[k]);

    return await request('/users', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateUserAccount: async (userId, userData) => {
    const fullName = (userData.fullName || userData.full_name || '').trim();
    const phone    = requireUacPhone(userData.phone || userData.phone_number);

    const payload = {
      email:        (userData.email || '').trim().toLowerCase() || undefined,
      username:     userData.username || undefined,
      full_name:    fullName || undefined,
      name:         fullName || undefined,
      role:         userData.role || undefined,
      phone_number: phone || undefined,
      phone:        phone || undefined,
      card_id:      userData.cardId   || userData.card_id   || undefined,
      photo_url:    userData.photoUrl || userData.photo_url || undefined,
      is_active:    userData.status ? userData.status !== 'Suspended' : undefined,
      status:       userData.status || undefined,
      teacher_designation: userData.teacherDesignation || userData.teacher_designation || undefined,
      main_class:   userData.mainClass || userData.main_class || undefined,
    };

    // Strip undefined fields
    Object.keys(payload).forEach(k => payload[k] === undefined && delete payload[k]);

    return await request(`/users/${userId}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  toggleUserAccountStatus: async (userId, newStatus) => {
    return await request(`/users/${userId}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status: newStatus }),
    });
  },

  deleteUserAccount: async (userId) => {
    return await request(`/users/${userId}`, { method: 'DELETE' });
  },

  provisionBackendClassTeacherDemos: async () => {
    ensureDemoClassTeacherAccounts();
    return [];
  },

  updateMyProfile: async ({ portal, name, photo }) => {
    return await request('/users/me', {
      method: 'PUT',
      body: JSON.stringify({
        portal,
        full_name: name,
        photo_url: photo,
      }),
    });
  },

  getAcademicSettings: () => request('/academic/settings'),
  getFeeTemplates: async ({ academicYear, academicTerm }) => feeTemplateSnapshot(await request(`/finance/fee-templates?${new URLSearchParams({academicYear,academicTerm})}`)),
  saveFeeTemplates: async (snapshot) => feeTemplateSnapshot(await request('/finance/fee-templates', {method:'PUT',body:JSON.stringify(snapshot)})),
  updateAcademicSettings: async (settings) => {
    return await request('/academic/settings', {
      method: 'PUT',
      body: JSON.stringify(settings),
    });
  },

  createCalendarEvent: async ({ title, start, end, type }) => {
    return await request('/academic/calendar', {
      method: 'POST',
      body: JSON.stringify({
        title,
        start_date: start,
        end_date: end || null,
        description: type || null,
        event_type: type || null,
      }),
    });
  },

  getCatalog: async (collection) => {
    return await request(`/academic/catalog/${collection}`);
  },

  getTeachingAssignments: async () => {
    return await request('/academic/teaching-assignments');
  },

  saveTeachingAssignment: async (assignment = {}) => {
    const classes = Array.isArray(assignment.classes) ? assignment.classes.map((value) => String(value || '').trim()).filter(Boolean) : [];
    const subjects = Array.isArray(assignment.subjects) ? assignment.subjects.map((value) => String(value || '').trim()).filter(Boolean) : [];
    const classAssigned = classes.join(', ');
    const subject = subjects.join(', ');
    const userId = String(assignment.userId || assignment.user_id || '').trim();
    const staffRecordId = String(assignment.staffRecordId || '').trim();
    const isUuid = (value) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

    if (!isUuid(userId) && !isUuid(staffRecordId)) {
      throw new Error('This teacher is not linked to a database record, so the assignment cannot be saved.');
    }

    let savedUser = null;
    let savedStaff = null;
    let lastError = null;

    if (isUuid(userId)) {
      try {
        savedUser = await request(`/users/${userId}`, {
          method: 'PUT',
          body: JSON.stringify({
            subject: subject || null,
            class_assigned: classAssigned || null,
            assigned_class: classAssigned || null,
          }),
        });
      } catch (err) {
        lastError = err;
      }
    }

    if (isUuid(staffRecordId) && staffRecordId !== userId) {
      const staffBody = {};
      if (classAssigned.length <= 100) staffBody.class_assigned = classAssigned || null;
      if (subject && subject.length <= 100) staffBody.department = subject;
      if (Object.keys(staffBody).length > 0) {
        try {
          savedStaff = await request(`/staff/${staffRecordId}`, {
            method: 'PATCH',
            body: JSON.stringify(staffBody),
          });
        } catch (err) {
          if (!savedUser) lastError = err;
        }
      }
    }

    if (!savedUser && !savedStaff) {
      throw lastError || new Error('The database did not save this teaching assignment.');
    }

    return {
      id: userId || staffRecordId,
      staffId: assignment.staffId || assignment.staff_id || '',
      userId,
      teacherName: assignment.teacherName || assignment.teacher_name || assignment.name || '',
      role: assignment.role || '',
      email: assignment.email || '',
      classes,
      subjects,
      class_assigned: classAssigned,
      subject,
    };
  },

  createCatalogEntry: async (collection, name, metadata = {}) => {
    return await request(`/academic/catalog/${collection}`, {
      method: 'POST',
      body: JSON.stringify({ name, ...metadata }),
    });
  },

  getScoreSheetEntries: async (params = {}) => {
    const query = new URLSearchParams(params).toString();
    const res = await request(`/sims/score-sheets${query ? `?${query}` : ''}`);
    const rows = Array.isArray(res) ? res : (res.scores || res.sheets || res.entries || res.items || res.data);
    if (!Array.isArray(rows)) throw new Error("Invalid score sheet list response.");
    const detailed = await Promise.all(rows.map(async row => {
      if (Array.isArray(row.scores) || row.student_id || row.studentId || !row.id) return row;
      const raw = await api.getScoreSheet(row.id);
      return raw.sheet || raw.score_sheet || raw.data || raw;
    }));
    return detailed.flatMap(row => Array.isArray(row.scores) ? row.scores.map(score => mapScoreSheetEntry({ ...row, scores: [score] })) : [mapScoreSheetEntry(row)]);
  },

  saveScoreSheet: async (entry) => {
    return await request('/sims/score-sheets/entry', {
      method: 'POST',
      body: JSON.stringify(scoreSheetPayload(entry)),
    });
  },

  getScoreSheet: (id) => request(`/sims/score-sheets/${encodeURIComponent(id)}`),
  updateScoreSheet: async (entryId, entry) => {
    const raw = rawAssessment(entry);
    if (raw.hasBreakdown) return api.saveScoreSheet(entry);
    return request(`/sims/score-sheets/${encodeURIComponent(entryId)}`, {
      method: 'PATCH', body: JSON.stringify({ class_score: raw.classScore, exam_score: raw.examScore, score_format: 'raw' }),
    });
  },
  publishScoreSheet: (id) => request(`/sims/test-results/${encodeURIComponent(id)}/publish`, { method: 'POST' }),

  createSecurityAlert: async (alert) => {
    return await request('/auth/security-alerts', {
      method: 'POST',
      body: JSON.stringify(alert),
    });
  },

  resolveSecurityAlert: async (id) => {
    return await request(`/auth/security-alerts/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'Acknowledged' }),
    });
  },

  deleteSecurityAlert: async (id) => {
    return await request(`/auth/security-alerts/${id}`, { method: 'DELETE' });
  },

  createDocumentRecord: async (record) => {
    return await request('/operations/documents', {
      method: 'POST',
      body: JSON.stringify(record),
    });
  },

  updateAcceptanceCheck: async (id, done) => {
    return await request(`/operations/acceptance-checks/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ done }),
    });
  },

  createServiceRecord: async (record) => {
    return await request('/operations/service-records', {
      method: 'POST',
      body: JSON.stringify(record),
    });
  },

  postAcademicBill: async (bill = {}) => {
    assertCompulsoryInitialBill(bill.items || []);
    const items = sanitizePostedBillItems(bill.items);
    if (!items.length) {
      throw new Error('A posted bill must include at least one fee item.');
    }
    const payload = {
      student_id: bill.student_id || bill.studentId || '',
      student_name: bill.student_name || bill.studentName || '',
      class_level: classLevelForBillPost(bill.class_level || bill.classLevel),
      items,
      total_amount: Number(bill.total_amount ?? bill.totalAmount) || items.reduce((sum, item) => sum + item.amount, 0),
      term: normalizeBillTerm(bill.term),
    };
    return await request('/finance/bills/post', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  postStudentAcademicBill: async (bill = {}) => {
    assertCompulsoryInitialBill(bill.items || []);
    const studentId = String(bill.student_id || bill.studentId || '').trim();
    if (!studentId) {
      throw new Error('A student id is required to post an official academic bill.');
    }
    if ((bill.items || []).some(item => !Number.isFinite(Number(item.amount ?? item.fee ?? 0)))) throw new Error('Every bill item needs a valid amount.');
    const items = sanitizePostedBillItems(bill.items);
    if (!items.length || items.some(item => !Number.isFinite(item.amount) || item.amount < 0)) {
      throw new Error('Bill items must contain valid non-negative amounts.');
    }
    const split = splitBillItemsForStudentLedger(items);
    const optionalTotal = split.optional_services.reduce((sum, item) => sum + Number(item.amount || 0), 0);
    const calculatedTotal = Math.round((split.tuition_fee + split.stationery_fee + optionalTotal - Number(bill.scholarship_discount ?? 0) + Number(bill.arrears_brought_forward ?? 0)) * 100) / 100;
    const totalPayable = Number(bill.total_payable ?? bill.totalAmount ?? bill.total_amount ?? calculatedTotal);
    if (!Number.isFinite(totalPayable) || totalPayable <= 0 || Math.round(totalPayable * 100) !== Math.round(calculatedTotal * 100)) {
      throw new Error('The bill total must equal its fee items, arrears and discount. No bill was posted.');
    }
    const academicYear = String(bill.academic_year || bill.academicYear || '').trim();
    if (!academicYear) throw new Error('Choose the learner’s registered academic year before posting a bill.');
    const payload = {
      student_id: studentId,
      academic_year: academicYear.slice(0, 50),
      term: normalizeBillTerm(bill.term),
      class_level: classLevelForBillPost(bill.class_level || bill.classLevel),
      tuition_fee: split.tuition_fee,
      stationery_fee: split.stationery_fee,
      optional_services: split.optional_services,
      arrears_brought_forward: Number(bill.arrears_brought_forward || 0) || 0,
      scholarship_discount: Number(bill.scholarship_discount || 0) || 0,
      total_payable: totalPayable,
      billed_by: String(bill.billed_by || bill.billedBy || getUserFullName() || 'Accounts Office').slice(0, 255) || 'Accounts Office',
      due_date: billDueDate(bill.due_date || bill.dueDate),
    };
    if (split.stationery_package_breakdown.length) {
      payload.stationery_package_breakdown = split.stationery_package_breakdown;
    }
    const saved = await request('/finance/bills/student', {
      method: 'POST',
      headers: { 'Idempotency-Key': await stableBillKey(payload) },
      body: JSON.stringify(payload),
    });
    const record = saved.bill || saved.data?.bill || saved.data || saved;
    const savedTotal = record.total_billed ?? record.total_payable ?? record.total_amount;
    if (!(record.bill_id || record.id) || savedTotal == null || !Number.isFinite(Number(savedTotal))) {
      throw new Error('The backend did not confirm the saved bill ID and amount. Refresh the ledger before retrying.');
    }
    if (savedTotal != null && Math.round(Number(savedTotal) * 100) !== Math.round(totalPayable * 100)) {
      throw new Error('The backend returned a different bill amount. Refresh the ledger and have Accounts reconcile this invoice before posting again.');
    }
    return saved;
  },

  postClassBillsBatch: async () => {
    throw new Error('Bulk billing is unavailable until the backend provides approved fee structures and a confirmed preview. No bills were posted.');
  },

  getStudentLedger: async (studentId) => {
    const id = String(studentId || '').trim();
    if (!id) {
      throw new Error('A student id is required to load the student ledger.');
    }
    const raw = await request(`/finance/students/${encodeURIComponent(id)}/ledger`);
    return mapStudentLedgerFromApi(raw);
  },

  persistPostedAcademicBills: async ({
    students = [],
    items = [],
    totalAmount,
    term = 'Term 1',
    classLevel,
    academicYear,
    billedBy,
    dueDate,
    useBatch = false,
    excludeStudentIds = [],
    billTemplateId,
  } = {}) => {
    const sanitizedItems = sanitizePostedBillItems(items);
    const total = Number(totalAmount) || sanitizedItems.reduce((sum, item) => sum + item.amount, 0);
    const result = { posted: 0, skipped: 0, failed: 0, errors: [], billIds: [], postedStudentKeys: [] };
    if (!hasLiveDatabaseSession()) {
      result.failed = Math.max(1, (students || []).length || 1);
      result.errors.push('No live database session. Sign out and sign in again with Head Admin or Accounts credentials so the bill can be saved on the server.');
      return result;
    }

    if (useBatch && classLevel) {
      try {
        const batch = await api.postClassBillsBatch({
          class_level: classLevel,
          academic_year: academicYear,
          term,
          apply_to_all_enrolled: true,
          exclude_student_ids: excludeStudentIds,
          bill_template_id: billTemplateId,
        });
        result.posted = Number(batch.students_billed_count ?? batch.posted ?? 0) || 0;
        result.skipped = Number(batch.excluded_count ?? 0) || 0;
        result.billIds = Array.isArray(batch.bill_ids) ? batch.bill_ids : [];
        result.totalAmountBilled = Number(batch.total_amount_billed || 0) || 0;
        if (!result.posted && result.skipped === 0) {
          result.failed = 1;
          result.errors.push('Class batch billing did not create any student bills.');
        }
        return result;
      } catch (error) {
        if (isLockedPeriodError(error)) {
          result.failed = 1;
          result.errors.push('The financial accounting period is currently locked. Bills cannot be posted until it is unlocked.');
          return result;
        }
        result.failed = 1;
        result.errors.push(error.message || 'Class batch billing failed.');
        return result;
      }
    }

    if (!sanitizedItems.length) {
      result.failed = 1;
      result.errors.push('A posted bill must include at least one fee item.');
      return result;
    }

    let targets = (Array.isArray(students) ? students : []).filter(Boolean);
    try {
      const remote = extractStudentList(await api.getStudents());
      targets = targets.map((stu) => {
        const name = stu.fullName || stu.name || stu.studentName;
        const code = String(stu.studentId || '').trim();
        const match = remote.find((row) => {
          const remoteCode = String(row.student_id_code || row.student_id || row.studentId || row.student_code || '').trim();
          const remoteName = row.full_name || row.fullName || row.name;
          const remoteId = String(row.id || '').trim();
          if (code && (code === remoteCode || code === remoteId)) return true;
          if (stu.id && String(stu.id) === remoteId) return true;
          return false;
        });
        if (!match) return stu;
        return {
          ...stu,
          id: match.id || stu.id,
          studentId: match.student_id_code || match.student_id || match.studentId || match.student_code || stu.studentId,
          fullName: stu.fullName || match.full_name || match.fullName,
          level: stu.level || match.level || match.class_level,
        };
      });
    } catch (error) {
      console.warn('Could not match billed students to the database roster:', error);
    }

    if (targets.length === 0) {
      result.failed = 1;
      result.errors.push('No matching student was found to post this bill.');
      return result;
    }

    const postOfficialStudentBill = async (student = {}) => {
      const ids = billStudentIdCandidates(student);
      if (!ids.length) {
        throw new Error(`No database student id for ${student.fullName || student.studentName || 'student'}`);
      }
      let lastError = null;
      for (const studentId of ids) {
        try {
          const response = await api.postStudentAcademicBill({
            student_id: studentId,
            class_level: student.level || student.classLevel || classLevel,
            items: sanitizedItems,
            total_amount: total,
            term: student.billingTerm || term,
            academic_year: student.billingAcademicYear || academicYear,
            billed_by: billedBy,
            due_date: dueDate,
          });
          return { alreadyBilled: false, studentId, response };
        } catch (error) {
          if (isLockedPeriodError(error)) {
            const locked = new Error('The financial accounting period is currently locked. Bills cannot be posted until it is unlocked.');
            locked.status = 400;
            throw locked;
          }
          lastError = error;
          if (isStudentMissingError(error)) continue;
          throw error;
        }
      }
      const missing = new Error(lastError?.message || `Student id does not match any existing student (${ids[0]}).`);
      missing.status = 404;
      throw missing;
    };

    targets = [...new Map(targets.map(student => [billStudentIdCandidates(student)[0], student])).values()];
    const outcomes = await runInChunks(targets, async (student) => {
      const outcome = await postOfficialStudentBill(student);
      return {
        ...outcome,
        studentKey: student.studentId || student.id || outcome.studentId,
      };
    });

    outcomes.forEach((outcome) => {
      if (outcome.status === 'fulfilled') {
        const value = outcome.value || {};
        if (value.alreadyBilled) {
          result.skipped += 1;
        } else {
          result.posted += 1;
          result.postedStudentKeys.push(value.studentKey);
          const savedBill = value.response?.bill || value.response?.data?.bill || value.response?.data || value.response;
          const billId = savedBill?.bill_id || savedBill?.id;
          if (billId) result.billIds.push(billId);
        }
      } else {
        result.failed += 1;
        result.errors.push(outcome.reason?.message || String(outcome.reason || 'Bill post failed'));
      }
    });
    return result;
  },

  cancelStudentBill: (feeId, reason, key) => request(`/finance/fees/${encodeURIComponent(feeId)}/cancel`, {
    method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify({ reason }),
  }),
  adjustStudentBill: async (adjustment, key) => {
    const feeId = adjustment.feeId || adjustment.fee_id;
    if (!feeId) throw new Error('A fee invoice UUID is required.');
    return await request(`/finance/fees/${encodeURIComponent(feeId)}/adjust`, {
      method: 'POST',
      headers: { 'Idempotency-Key': key },
      body: JSON.stringify({
        adjustment_type: adjustment.adjustmentType || adjustment.adjustment_type || 'CREDIT',
        amount: Number(adjustment.amount) || 0,
        reason: adjustment.reason,
        invoice_no: adjustment.invoiceNo || adjustment.invoice_no,
        class_level: adjustment.classLevel || adjustment.class_level,
        student_name: adjustment.studentName || adjustment.student_name,
        posted_by: adjustment.postedBy || adjustment.posted_by,
      }),
    });
  },

  // --- Semester & Exam Registrations ---
  getSemesterRegistrations: async () => {
    return await request('/sims/semester-registration');
  },

  createSemesterRegistration: async (regData) => {
    return await request('/sims/semester-registration', {
      method: 'POST',
      body: JSON.stringify({
        student_id: regData.studentId || regData.student_id,
        class_level: regData.classLevel || regData.class_level,
        class_section: regData.classSection || regData.class_section,
        academic_year: regData.academicYear || regData.academic_year,
        term: regData.term,
        student_name: regData.studentName || regData.student_name,
      }),
    });
  },

  deleteSemesterRegistration: async (id) => {
    return await request(`/sims/semester-registration/${id}`, {
      method: 'DELETE',
    });
  },

  getExamRegistrations: async () => {
    return await request('/exams/registrations');
  },

  createExamRegistration: async (examData = {}) => {
    const studentId = [examData.studentUuid, examData.id, examData.studentId, examData.student_id]
      .map((value) => String(value || '').trim())
      .find((value) => isUuid(value));
    if (!studentId) {
      throw new Error('This student has no database id, so the exam registration cannot be saved.');
    }
    const subjects = (Array.isArray(examData.subjects) ? examData.subjects : [])
      .map((subject) => String(subject || '').trim())
      .filter(Boolean)
      .slice(0, 30);
    if (!subjects.length) {
      throw new Error('Select at least one subject before registering this candidate.');
    }
    const classLevel = String(examData.classLevel || examData.class_level || examData.level || '').trim();
    const examType = String(examData.examType || examData.exam_type || '').trim();
    const examCenter = String(examData.examCenter || examData.exam_center || '').trim();
    if (!classLevel || !examType || !examCenter) {
      throw new Error('Class, exam type, and exam hall are required.');
    }
    return await request('/exams/register', {
      method: 'POST',
      body: JSON.stringify({
        student_id: studentId,
        class_level: classLevel.slice(0, 50),
        academic_year: examData.academicYear || examData.academic_year || null,
        term: examData.term || null,
        exam_type: examType.slice(0, 100),
        exam_center: examCenter.slice(0, 150),
        subjects,
      }),
    });
  },

  createBulkExamRegistration: async (examData = {}) => {
    const studentIds = (examData.studentIds || examData.student_ids || examData.students || [])
      .map((student) => {
        if (student && typeof student === 'object') {
          return [student.studentUuid, student.id, student.studentId, student.student_id]
            .map((value) => String(value || '').trim())
            .find((value) => isUuid(value)) || '';
        }
        return isUuid(student) ? String(student).trim() : '';
      })
      .filter(Boolean)
      .slice(0, 1000);
    const subjects = (Array.isArray(examData.subjects) ? examData.subjects : [])
      .map((subject) => String(subject || '').trim())
      .filter(Boolean)
      .slice(0, 30);
    const classLevel = String(examData.classLevel || examData.class_level || '').trim();
    const examType = String(examData.examType || examData.exam_type || '').trim();
    const examCenter = String(examData.examCenter || examData.exam_center || '').trim();
    if (!studentIds.length) {
      throw new Error('None of the selected students have a database id, so the class cannot be registered.');
    }
    if (!subjects.length || !classLevel || !examType || !examCenter) {
      throw new Error('Class, exam type, exam hall, and at least one subject are required.');
    }
    return await request('/exams/register/bulk', {
      method: 'POST',
      body: JSON.stringify({
        class_level: classLevel.slice(0, 50),
        academic_year: examData.academicYear || examData.academic_year || null,
        term: examData.term || null,
        exam_type: examType.slice(0, 100),
        exam_center: examCenter.slice(0, 150),
        subjects,
        student_ids: studentIds,
      }),
    });
  },

  deleteExamRegistration: async (id, reason = 'Cancelled by Academic Head') => {
    const text = String(reason || 'Cancelled by Academic Head').trim();
    return await request(`/exams/registrations/${id}`, {
      method: 'DELETE',
      body: JSON.stringify({ reason: text.length >= 3 ? text.slice(0, 2000) : 'Cancelled by Academic Head' }),
    });
  },
};
