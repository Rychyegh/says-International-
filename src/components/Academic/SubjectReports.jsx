import React, { useRef, useState } from 'react';
import { GraduationCap, Printer, Search } from 'lucide-react';
import { request } from '../../services/api';
import { usePortalData } from '../../data/PortalStore';
import { CLASS_SUBCLASS_MAP, getCustomSubClassMap } from '../../data/classStructure';
import { catalogNames } from '../../lib/catalogNames';
import { loadSubjectReport } from '../../lib/subjectReports';
import { PrintDocument, printDocument } from '../Finance/AccountingUI';
import SchoolPrintHeader from '../School/SchoolPrintHeader';
import './SubjectReports.css';

const detail = {
  student_code: 'Code',
  student_name: 'Learner',
  teacher_name: 'Teacher',
  category: 'Category',
  arrival_test: 'Arrival test',
  class_test_1: 'Test 1',
  class_test_2: 'Test 2',
  class_test_3: 'Test 3',
  class_test_total: 'Test total',
  class_score_converted: 'Class points',
  raw_exam_score: 'Raw exam',
  exam_score_converted: 'Exam points',
  total_score: 'Final',
  grade: 'Grade',
  remarks: 'Remarks',
};
const summary = {
  subject: 'Subject',
  count: 'Scored learners',
  total: 'Total marks',
  average: 'Average',
  highest: 'Highest',
  lowest: 'Lowest',
};
const unique = (items) => [...new Set(items.filter(Boolean))];

function ReportSheet({ report, title, consolidated }) {
  const { scope, rows, total } = report;
  const columns = Object.entries(consolidated ? summary : detail);
  return (
    <article className={'subject-sheet ' + (consolidated ? 'summary-sheet' : 'detail-sheet')}>
      <SchoolPrintHeader logo="/remalj-carewell-logo.png" />
      <h3>{title}</h3>
      <p>
        {[scope.subject, scope.sub_class || scope.class_level, scope.academic_year, scope.term]
          .filter(Boolean)
          .join(' · ')}
      </p>
      <table aria-label={title}>
        <thead>
          <tr>
            {columns.map(([field, label]) => (
              <th scope="col" key={field}>
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.entry_key ?? row.subject}>
              {columns.map(([field]) => (
                <td key={field}>{row[field] ?? '—'}</td>
              ))}
            </tr>
          ))}
        </tbody>
        {consolidated && (
          <tfoot>
            <tr>
              <th colSpan={2} scope="row">
                Overall total
              </th>
              <td>{total}</td>
              <td colSpan={3} />
            </tr>
          </tfoot>
        )}
      </table>
    </article>
  );
}

export default function SubjectReports({ consolidated }) {
  const { academicSettings: settings = {}, results = [], classLevels = [], subjects = [] } = usePortalData();
  const [selection, setSelection] = useState({ class_level: '', sub_class: '', subject: '' });
  const [report, setReport] = useState(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const generation = useRef(0);
  const year = settings.academicYear || settings.academic_year,
    term = settings.academicTerm || settings.academic_term;
  const scope = { academic_year: year || '', term: term || '', ...selection };
  const title = consolidated ? 'Consolidated subject performance' : 'Subject assessment by term';
  const sections = unique([
    ...(CLASS_SUBCLASS_MAP[scope.class_level] || []),
    ...(getCustomSubClassMap()[scope.class_level] || []),
  ]);
  const fields = [
    [
      'academic_year',
      'Academic year',
      unique([year, ...results.map((r) => r.year || r.academic_year)])
        .sort()
        .reverse(),
    ],
    ['term', 'Term', unique([term, 'Term 1', 'Term 2', 'Term 3', ...results.map((r) => r.term)])],
    ['class_level', 'Class level', unique(catalogNames(classLevels))],
    ['sub_class', 'Subclass', sections],
  ];
  if (!consolidated) fields.push(['subject', 'Subject', unique(catalogNames(subjects))]);
  function change(field, value) {
    generation.current++;
    setSelection({ ...scope, [field]: value, ...(field === 'class_level' ? { sub_class: '' } : {}) });
    setReport(null);
    setBusy(false);
    setError('');
  }
  async function submit(event) {
    event.preventDefault();
    const current = ++generation.current;
    setSelection(scope);
    setBusy(true);
    setReport(null);
    setError('');
    try {
      const result = await loadSubjectReport(request, scope, consolidated);
      if (current === generation.current) setReport(result);
    } catch (err) {
      const message = err.payload?.detail?.message || err.message;
      if (current === generation.current)
        setError((err.status ? 'HTTP ' + err.status + ' · ' : '') + message);
    } finally {
      if (current === generation.current) setBusy(false);
    }
  }
  const content = report && <ReportSheet {...{ report, title, consolidated }} />;
  return (
    <div className="assessment-report-dialog subject-dialog">
      <div className="assessment-report-intro">
        <span className="assessment-report-icon">
          <GraduationCap />
        </span>
        <div>
          <span className="assessment-report-eyebrow">ACADEMIC REPORTS</span>
          <h2>{title}</h2>
          <p>
            {consolidated
              ? 'Compare approved final marks across subjects.'
              : 'Review saved test and exam marks for one subject.'}
          </p>
        </div>
      </div>
      <form onSubmit={submit}>
        <fieldset className="assessment-report-fields">
          {fields.map(([field, label, options]) => (
            <label key={field} className={field === 'subject' ? 'assessment-report-student' : ''}>
              <span>
                {label}
                {field === 'sub_class' ? ' (optional)' : ''}
              </span>
              <select
                aria-label={label}
                value={scope[field]}
                required={field !== 'sub_class'}
                disabled={field === 'sub_class' && !sections.length}
                onChange={(e) => change(field, e.target.value)}
              >
                <option value="">
                  {field === 'sub_class' ? 'All subclasses' : 'Select ' + label.toLowerCase()}
                </option>
                {options.map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            </label>
          ))}
          <div className="assessment-report-actions">
            <span role="status">
              {busy ? 'Loading approved results…' : 'Only approved results appear on reports.'}
            </span>
            <button className="assessment-preview-button" disabled={busy}>
              <Search size={16} />
              Preview report
            </button>
          </div>
        </fieldset>
      </form>
      {error && (
        <p className="assessment-report-error" role="alert">
          {error}
        </p>
      )}
      {report &&
        (report.rows.length ? (
          <>
            <div className="assessment-report-result-toolbar">
              <strong>
                {report.rows.length} {consolidated ? 'subjects' : 'learners'}
              </strong>
              <button onClick={printDocument}>
                <Printer size={16} />
                Print / Save PDF
              </button>
            </div>
            <div className="subject-scroll" tabIndex={0}>
              {content}
            </div>
            <PrintDocument>{content}</PrintDocument>
          </>
        ) : (
          <p className="assessment-report-empty" role="status">
            No approved assessments match this selection.
          </p>
        ))}
    </div>
  );
}
