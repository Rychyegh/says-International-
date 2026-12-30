import AcademicRosterStatus from './AcademicRosterStatus';
import { loadReportAttendance, overallGrade, SubjectPerformance } from './TerminalReportDetails';
import { reportAttendanceText } from '../../lib/reportAttendance';
import { reportAccess } from '../../lib/reportLifecycle';
import ReportDecision from './ReportDecision';
import SubjectReports from './SubjectReports';
import TerminalReportRemarks from './TerminalReportRemarks';
import { mergeApprovedRemarks } from '../../lib/terminalReportRemarks';
import { displayGrade } from '../../lib/schoolGrading';
import React, { useEffect, useRef, useState } from 'react';
import { CalendarDays, GraduationCap, BookOpen, Printer, Search } from 'lucide-react';
import { api, getAuthUser } from '../../services/api';
import { usePortalData } from '../../data/PortalStore';
import { PrintDocument, printDocument } from '../Finance/AccountingUI';
import SchoolPrintHeader from '../School/SchoolPrintHeader';
import { catalogNames } from '../../lib/catalogNames';
import { loadClassTerminalReports, reportClass, terminalSummary, individualSubjectAverages, withSubjectAverages } from '../../lib/terminalReportRecords';
import './AssessmentReports.css';

const unique = values => [...new Set(values.filter(Boolean))];
export default function AssessmentReports({ title }) {
  if (/subject based assessment/i.test(title)) {
    return <SubjectReports key={title} consolidated={/consolidated/i.test(title)} />;
  }
  return <TerminalReports title={title} />;
}

function TerminalReports({ title }) {
  const { academicRoster, onboardedStudents = [], academicSettings = {}, classLevels = [], subjects = [], results = [] } = usePortalData();
  const [scope, setScope] = useState({ academic_year:academicSettings.academicYear || '', term:academicSettings.academicTerm || '', class_level:academicRoster?.level || '', student_id:'', subject:'' });
  const [report, setReport] = useState(null), [error,setError] = useState(''), [busy,setBusy] = useState(false);
  const [attendanceError,setAttendanceError] = useState('');
  const lock = useRef(false);
  const user = getAuthUser();
  const canReview = reportAccess(user).reviewer;
  const canReviewRemarks = canReview || user?.role === 'head_admin';
  const remarkPeriod=JSON.stringify([scope.academic_year,scope.term,scope.class_level]);
  const activeRemarkPeriod=useRef(remarkPeriod);activeRemarkPeriod.current=remarkPeriod;
  const onRemarkRecords=records=>{if(activeRemarkPeriod.current===remarkPeriod)setReport(current=>current?{...current,reports:mergeApprovedRemarks(current.reports,records,scope)}:current);};
  const touched = useRef(new Set());
  useEffect(()=>{setScope(s=>({...s,
    academic_year:touched.current.has('academic_year')?s.academic_year:(academicSettings.academicYear || academicSettings.academic_year || s.academic_year),
    term:touched.current.has('term')?s.term:(academicSettings.academicTerm || academicSettings.academic_term || s.term),
  }));},[academicSettings.academicYear,academicSettings.academic_year,academicSettings.academicTerm,academicSettings.academic_term]);
  const yearGroup = /year group/i.test(title);
  const individual = /Individual/i.test(title) && !yearGroup;
  const subject = /Subject/i.test(title) && !/Consolidated/i.test(title);
  const type = individual ? 'individual' : yearGroup ? 'class' : /Consolidated/i.test(title) ? 'consolidated' : subject ? 'subject' : 'class';
  const years = unique([academicSettings.academicYear || academicSettings.academic_year,...results.map(r=>r.year || r.academic_year)]).sort().reverse();
  const terms = unique([academicSettings.academicTerm || academicSettings.academic_term,'Term 1','Term 2','Term 3',...results.map(r=>r.term)]);
  const classes = unique([...(academicRoster?.levels || []),...catalogNames(classLevels),...onboardedStudents.map(s=>s.level || s.classLevel),...results.map(r=>r.classLevel)]);
  const subjectOptions = unique([...catalogNames(subjects),...results.map(r=>r.subject)]);
  const students = onboardedStudents.filter(s=>!scope.class_level || reportClass(s.level || s.classLevel).level===reportClass(scope.class_level).level);
  const change = (field,value) => {
    if (field === 'class_level') academicRoster?.selectLevel(value);
    touched.current.add(field);
    setScope(s => ({...s,[field]:value,...(field==='class_level'?{student_id:''}:{})}));
    setReport(null);
    setError('');
    setAttendanceError('');
  };
  const submit = async event => {
    event.preventDefault();if(lock.current)return;lock.current=true;setBusy(true);setAttendanceError('');setReport(null);setError('');
    try {
      const response = type==='class'
        ? await loadClassTerminalReports({api,scope,students:onboardedStudents,settings:academicSettings})
        : await api.getAssessmentReport({...scope,report_type:type});
      const data=response.data || response;
      if (!Array.isArray(data.reports) || data.reports.some(item=>!item || !Array.isArray(item.rows))) throw new Error('The backend did not return assessment report rows.');
      let reports;
      let averageWarning = '';
      try {
        reports = individual ? await individualSubjectAverages(api, data.reports, scope)
          : withSubjectAverages(data.reports, scope, data.complete === false ? [] : data.reports);
      } catch (failure) {
        if (failure.status === 401) throw failure;
        reports = withSubjectAverages(data.reports, scope, []);
        averageWarning = 'Subject averages unavailable. ' + failure.message;
      }
      try {
        reports = await loadReportAttendance(reports, onboardedStudents, scope);
      } catch (failure) {
        if (failure.status === 401) throw failure;
        setAttendanceError(`Report loaded, but attendance is unavailable: ${failure.message}`);
      }
      setReport({...data, reports, averageWarning});
    } catch(err) {setError(err.message);} finally {lock.current=false;setBusy(false);}
  };
  const content = report && (
    <article className="assessment-report-output">
      {report.reports.map((item, i) => (
        <TerminalSheet key={item.student_id || i} item={item} scope={scope} compactSummary={individual || (type === 'class' && !yearGroup)}
          title={title.replace(/^Print /i, '')} />
      ))}
    </article>
  );
  return <div className="assessment-report-dialog">
    <div className="assessment-report-intro"><span className="assessment-report-icon"><GraduationCap size={24}/></span><div><span className="assessment-report-eyebrow">ACADEMIC REPORTS</span><h2>Prepare your assessment report</h2><p>Choose the academic period and class to preview approved results.</p></div></div>
    <form onSubmit={submit}><fieldset disabled={busy} className="assessment-report-fields">
      <label><span><CalendarDays size={15}/>Academic year</span><select aria-label="Academic year" required value={scope.academic_year} onChange={e=>change('academic_year',e.target.value)}><option value="">Select academic year</option>{years.map(x=><option key={x}>{x}</option>)}</select></label>
      <label><span><CalendarDays size={15}/>Term</span><select aria-label="Term" required value={scope.term} onChange={e=>change('term',e.target.value)}><option value="">Select term</option>{terms.map(x=><option key={x}>{x}</option>)}</select></label>
      <label><span><GraduationCap size={15}/>Class level</span><select aria-label="Class level" required value={scope.class_level} onChange={e=>change('class_level',e.target.value)}><option value="">Select class level</option>{classes.map(x=><option key={x}>{x}</option>)}</select></label>
      <label><span><BookOpen size={15}/>Subject</span><select aria-label="Subject" required={subject} value={scope.subject} onChange={e=>change('subject',e.target.value)}><option value="">{subject?'Select subject':'All subjects'}</option>{subjectOptions.map(x=><option key={x}>{x}</option>)}</select></label>
      {individual && <label className="assessment-report-student"><span>Student</span><select aria-label="Student" required value={scope.student_id} onChange={e=>change('student_id',e.target.value)}><option value="">Select student</option>{students.map(s=><option key={s.id || s.studentId} value={s.id || s.studentId}>{s.fullName || s.studentName || s.name}</option>)}</select></label>}
      <div className="assessment-report-actions"><span>Only approved results appear on reports.</span><button className="assessment-preview-button" disabled={busy || (academicRoster && !students.length)}><Search size={16}/>{busy?'Loading results…':'Preview report'}</button></div>
      <AcademicRosterStatus roster={academicRoster} onRefresh={()=>change('student_id','')}/>
    </fieldset></form>
    {error && <p role="alert" className="assessment-report-error">{error}</p>}
    {report?.averageWarning && <p role="status" className="assessment-report-error">{report.averageWarning}</p>}
    {attendanceError && <p role="status" className="assessment-report-error">{attendanceError}</p>}
    {report ? <><div className="assessment-report-result-toolbar"><strong>{report.reports.length} report{report.reports.length===1?'':'s'} ready</strong><button disabled={!report.reports.length} onClick={printDocument}><Printer size={16}/> Print / Save PDF</button></div>{report.reports.length?content:<p className="assessment-report-empty">No approved assessments match this selection.</p>}{canReviewRemarks && report.reports.some(item=>item.student_id) && <TerminalReportRemarks key={remarkPeriod} reports={report.reports.filter(item=>item.student_id)} scope={scope} canReview onRecords={onRemarkRecords} />}{canReview && !scope.subject && <ReportDecision key={remarkPeriod} reports={report.reports.filter(item=>item.student_id)} scope={scope} reviewer />}<PrintDocument>{content}</PrintDocument></> : !error && <div className="assessment-report-placeholder"><BookOpen size={28}/><strong>Your report preview will appear here</strong><span>Select your filters above to get started.</span></div>}
  </div>;
}

const displayMark = value => value == null || value === '' ? '—' : value;

function TerminalSheet({ item, scope, title, compactSummary }) {
  const rows = item.rows;
  const summary = terminalSummary(item);
  const stats = [
    ['No. of subjects', summary.subject_count],
    ['Total score', summary.total_score],
  ];
  if (!compactSummary) {
    stats.push(
      ['Highest score', summary.highest_score],
      ['Lowest score', summary.lowest_score],
      ['Average score', summary.average_score],
      ['Overall grade', overallGrade(summary)],
    );
  }
  return (
    <section className="assessment-report-sheet" aria-label={title}>
      <div className="terminal-sheet-heading">
        <SchoolPrintHeader />
        <div className="terminal-sheet-title">
          <h2>{scope.subject ? title + ' · ' + scope.subject : 'OFFICIAL STUDENT END OF TERM REPORT'}</h2>
        </div>
        <dl className="terminal-sheet-learner">
          <div><dt>Student name</dt><dd>{item.student_name || '—'}</dd></div>
          <div><dt>Student ID</dt><dd>{item.student_code || item.student_id || '—'}</dd></div>
          <div><dt>Class</dt><dd>{item.sub_class || item.class_level || scope.class_level}</dd></div>
          <div><dt>Academic year</dt><dd>{scope.academic_year}</dd></div>
          <div><dt>Term</dt><dd>{scope.term}</dd></div>
          <div><dt>Attendance</dt><dd>{reportAttendanceText(item)}</dd></div>
          <div><dt>Next term begins</dt><dd>{displayMark(item.resumption_date)}</dd></div>
        </dl>
      </div>
      {rows.length > 0 && !scope.subject && (
        <dl className={compactSummary ? 'terminal-sheet-stats terminal-sheet-stats--compact' : 'terminal-sheet-stats'}>
          {stats.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{displayMark(value)}</dd></div>)}
        </dl>
      )}
      <div className="terminal-sheet-scroll">
        <table className="terminal-sheet-marks" aria-label="Subject scores">
          <thead><tr>
            {['Subject', 'Class score', 'Exam score', 'Total / 100', 'Subject average', 'Grade', 'Comments'].map(label =>
              <th key={label} scope="col">{label}</th>)}
          </tr></thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={index}>
                <th scope="row">{row.subject || '—'}</th>
                <td>{displayMark(row.class_score)}</td>
                <td>{displayMark(row.exam_score)}</td>
                <td>{displayMark(row.total)}</td>
                <td>{displayMark(row.subject_average)}</td>
                <td>{displayGrade(row.grade, row.total, row.letter_grade)}</td>
                <td>{row.remark || '—'}</td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={7}>No approved scores for this period.</td></tr>}
          </tbody>
        </table>
      </div>
      <div className="terminal-sheet-remarks">
        <div><h3>Class teacher’s remarks</h3><p>{item.teacher_comment || '—'}</p></div>
        <div><h3>Headteacher’s remarks</h3><p>{item.head_comment || '—'}</p></div>
      </div>
      <SubjectPerformance rows={rows} />
    </section>
  );
}
