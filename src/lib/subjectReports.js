import { canonicalSchoolClass } from './classLabelMatch.js';

const key = (value) =>
  String(value ?? '')
    .trim()
    .toLowerCase();
const level = (value) => key(canonicalSchoolClass(value));
const uuid = (value) => /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value);
const missing = 'The report export is incomplete. Refresh before printing.';

async function readAll(request, path, params, keys) {
  const rows = [],
    seen = new Set();
  let page = 1,
    total;
  for (;;) {
    const query = new URLSearchParams(params);
    if (page > 1) query.set('page', page);
    const { data: body, totalCount } = await request(path + '?' + query, {
      cache: 'no-store',
      includeResponseMetadata: true,
    });
    const data = body.data ?? body;
    const batch = Array.isArray(data) ? data : keys.map((k) => data[k]).find(Array.isArray);
    if (!batch) throw new Error(missing);
    const meta =
      data.pagination ?? body.pagination ?? data.meta ?? body.meta ?? (Array.isArray(data) ? body : data);
    const count = meta.total ?? meta.total_count ?? body.total ?? totalCount;
    if (count != null) {
      if (!Number.isSafeInteger(+count) || +count < 0 || (total != null && total !== +count))
        throw new Error(missing);
      total = +count;
    }
    const signature = JSON.stringify(batch.map((r) => r.id ?? r.entry_key ?? r.student_id));
    if (seen.has(signature)) throw new Error(missing);
    seen.add(signature);
    rows.push(...batch);
    const more =
      meta.has_more ||
      meta.next ||
      meta.next_page ||
      page < (meta.total_pages ?? meta.pages) ||
      rows.length < total;
    if (!more) {
      if ((total != null && rows.length !== total) || meta.complete === false) throw new Error(missing);
      return rows;
    }
    if (!batch.length || (total != null && rows.length >= total)) throw new Error(missing);
    page++;
  }
}

async function expandSheets(request, sheets) {
  const rows = [];
  for (let sheet of sheets) {
    if (!sheet.student_id && !Array.isArray(sheet.scores)) {
      if (!sheet.id) throw new Error(missing);
      const response = await request('/sims/score-sheets/' + encodeURIComponent(sheet.id), {
        cache: 'no-store',
      });
      const data = response.data ?? response;
      sheet = { ...sheet, ...(data.sheet ?? data.score_sheet ?? data) };
    }
    if (Array.isArray(sheet.scores)) {
      const { scores, ...common } = sheet;
      for (const score of scores) rows.push({ ...common, ...score });
    } else if (sheet.student_id) rows.push(sheet);
    else throw new Error(missing);
  }
  return rows;
}

const mark = (value) => {
  if (value == null || value === '') return null;
  if (
    !['number', 'string'].includes(typeof value) ||
    !String(value).trim() ||
    !Number.isFinite(+value) ||
    +value < 0
  )
    throw new Error('Invalid saved mark. Reconcile the assessment before printing.');
  return +value;
};
const tests = ['arrival_test', 'class_test_1', 'class_test_2', 'class_test_3', 'class_test_total'];
const marks = [...tests, 'class_score_converted', 'raw_exam_score', 'exam_score_converted', 'total_score'];
const time = (row) => Date.parse(row.published_at || row.updated_at) || 0;

function approvedRows(records, students, scope) {
  const roster = new Map(students.map((s) => [key(s.id ?? s.student_id), s]));
  const latest = new Map();
  for (const record of records) {
    if (!['approved', 'published'].includes(key(record.status)) || record.is_published === false) continue;
    if (
      key(record.academic_year) !== key(scope.academic_year) ||
      key(record.term) !== key(scope.term) ||
      level(record.class_level) !== level(scope.class_level) ||
      (scope.subject && key(record.subject) !== key(scope.subject))
    )
      continue;
    const id = key(record.student_id),
      student = roster.get(id);
    const entry = record.entry_key || record.score_sheet_id || record.id;
    if (!uuid(id) || !student || !entry || !key(record.subject))
      throw new Error(
        'An approved assessment could not be matched to the historical register. Reconcile enrollment before printing.',
      );
    const section = record.sub_class || record.class_section || student.sub_class;
    if (
      (scope.sub_class && level(section) !== level(scope.sub_class)) ||
      (student.sub_class && level(section) !== level(student.sub_class))
    )
      throw new Error('Conflicting historical subclass. Reconcile the period register before printing.');
    const row = {
      ...record,
      entry_key: entry,
      student_code: record.student_code || student.student_code || student.studentId,
      student_name: record.student_name || student.student_name || student.full_name || student.fullName,
    };
    for (const field of marks) {
      const fallback = tests.includes(field)
        ? record.class_breakdown?.[field]
        : record.score_format === 'weighted' && field.endsWith('_converted')
          ? record[field.replace('_converted', '')]
          : null;
      row[field] = mark(field in record ? record[field] : fallback);
    }
    const group = JSON.stringify([id, key(row.subject), key(row.academic_year), key(row.term)]);
    const prior = latest.get(group);
    if (prior) {
      const version = Number(row.approval_version ?? 0) - Number(prior.approval_version ?? 0);
      const order =
        row.entry_key === prior.entry_key
          ? version || time(row) - time(prior)
          : time(row) - time(prior) || version;
      if (order < 0) continue;
      if (!order) {
        if (row.entry_key !== prior.entry_key)
          throw new Error('Conflicting approved assessments. Reconcile before printing.');
        for (const field of marks) {
          if (row[field] != null && prior[field] != null && row[field] !== prior[field])
            throw new Error('Saved marks disagree between sources. Refresh before printing.');
          row[field] ??= prior[field];
        }
        for (const field of [
          'result_id',
          'score_sheet_id',
          'updated_at',
          'published_at',
          'teacher_name',
          'category',
          'grade',
          'remarks',
        ]) {
          if (prior[field] != null) row[field] ??= prior[field];
        }
      }
    }
    latest.set(group, row);
  }
  return [...latest.values()].sort((a, b) => String(a.student_name).localeCompare(String(b.student_name)));
}

function consolidate(records) {
  const groups = new Map();
  for (const { subject, total_score: score } of records) {
    if (score == null) continue;
    const group = groups.get(key(subject)) ?? { subject, count: 0, total: 0, highest: score, lowest: score };
    group.count++;
    group.total += score;
    group.highest = Math.max(group.highest, score);
    group.lowest = Math.min(group.lowest, score);
    groups.set(key(subject), group);
  }
  const rows = [...groups.values()].sort((a, b) => a.subject.localeCompare(b.subject));
  const format = new Intl.NumberFormat('en', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
    useGrouping: false,
  });
  for (const row of rows) {
    row.total = Number(row.total.toFixed(10));
    row.average = format.format(row.total / row.count);
  }
  return { rows, total: Number(rows.reduce((sum, r) => sum + r.total, 0).toFixed(10)) };
}

export async function loadSubjectReport(request, scope, consolidated) {
  const { academic_year, term, class_level, sub_class, subject } = scope;
  if (!academic_year || !term || !class_level || (!consolidated && !subject))
    throw new Error('Complete the required report filters.');
  const period = { academic_year, term, class_level, ...(sub_class ? { sub_class } : {}) };
  const params = consolidated ? period : { ...period, subject };
  const [students, results, sheets] = await Promise.all([
    readAll(request, '/students', period, ['students', 'items', 'results']),
    readAll(request, '/results', params, ['results', 'items']),
    readAll(request, '/sims/score-sheets', params, [
      'sheets',
      'scores',
      'entries',
      'items',
      'score_sheets',
    ]).then((rows) => expandSheets(request, rows)),
  ]);
  const rows = approvedRows([...results, ...sheets], students, params);
  return { ...(consolidated ? consolidate(rows) : { rows }), scope: params };
}
