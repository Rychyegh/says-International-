import { examClasses } from '../../lib/examClasses';
import { findScoreEntry, isPublished, scoreSubjects } from '../../lib/scoreScope';
import { canonicalSchoolClass } from '../../lib/classLabelMatch';
import React, { useState, useMemo, useEffect, useRef } from 'react';
import { proficiencyGrade, proficiencyRemark } from '../../lib/schoolGrading';
import { usePortalData } from '../../data/PortalStore';
import { getUserFullName, getAuthUser } from '../../services/api';
import { getMappedSubClasses, isLegacySectionLabel, normalizeSubClass } from '../../data/classStructure';

// Each of the four class tests is marked over 100, so the class test total is out of 400
const CLASS_TEST_MAX = 100;
const CLASS_TEST_COUNT = 4;
const CLASS_TEST_TOTAL_MAX = CLASS_TEST_MAX * CLASS_TEST_COUNT;



function detectStudentClassAndSub(student) {
  if (!student) return { classLevel: 'Basic 1', subClassLevel: 'Basic 1A' };
  let level = (student.level || student.classLevel || student.class || '').trim();
  let sub = (student.classSection || student.subClass || student.stream || student.section || '').trim();

  // If level contains e.g. "Basic 1A" or "JHS 3A"
  const match = level.match(/^(Creche|Nursery \d|Kindergarten \d|KG \d|Basic \d|JHS \d)\s*([A-Z0-9]+)$/i);
  if (match) {
    level = match[1];
    if (!sub) sub = `${match[1]} ${match[2]}`.trim();
  }

  // Normalize JHS to Basic
  if (level.toUpperCase() === 'JHS 1') level = 'Basic 7';
  if (level.toUpperCase() === 'JHS 2') level = 'Basic 8';
  if (level.toUpperCase() === 'JHS 3') level = 'Basic 9';

  if (!level) level = 'Basic 1';
  if (!sub) {
    const mapped = getMappedSubClasses(level);
    sub = (mapped && mapped.length > 0) ? mapped[0] : `${level}A`;
  }
  return { classLevel: level, subClassLevel: sub };
}

function compactLabel(value) {
  return canonicalSchoolClass(value).replace(/\s+/g, '').toLowerCase();
}

function canonicalClassLevel(value) {
  return canonicalSchoolClass(value).toLowerCase();
}

function splitEmbeddedClass(value) {
  const raw = canonicalSchoolClass(value);
  const match = raw.match(/^(Creche|Nursery \d|Kindergarten \d|KG \d|Basic \d|JHS \d)\s*([A-Z])$/i);
  if (!match) return { level: raw, section: '' };
  return { level: match[1], section: match[2] };
}

function subclassKey(classLevel, section) {
  const raw = String(section || '').trim();
  if (!raw) return '';
  const squeezed = raw.replace(/\s+([A-Za-z])$/g, '$1');
  const mapped = getMappedSubClasses(classLevel);
  const exact = mapped.find((item) => compactLabel(item) === compactLabel(squeezed) || compactLabel(item) === compactLabel(raw));
  if (exact) return compactLabel(exact);
  if (/^[ab]$/i.test(raw) || isLegacySectionLabel(raw)) return compactLabel(normalizeSubClass(classLevel, raw));
  return compactLabel(squeezed);
}

function studentMatchesSelectedClass(student, classLevel, subClassLevel) {
  const rawLevel = String(student?.level || student?.classLevel || student?.class || '').trim();
  const rawSection = String(student?.classSection || student?.subClass || student?.stream || student?.section || '').trim();
  if (!rawLevel && !rawSection) return false;

  const levelSource = splitEmbeddedClass(rawLevel);
  const sectionSource = levelSource.section ? levelSource : splitEmbeddedClass(rawSection);
  const level = levelSource.level || sectionSource.level;
  const section = rawSection || levelSource.section;
  if (!level || canonicalClassLevel(level) !== canonicalClassLevel(classLevel)) return false;
  if (!subClassLevel) return true;
  return subclassKey(classLevel, section || level) === subclassKey(classLevel, subClassLevel);
}

function persistStudentScores(saveScoreSheetEntry, payload) {
  if (typeof saveScoreSheetEntry !== 'function') throw new Error('Score saving is unavailable.');
  return saveScoreSheetEntry(payload);
}

export default function ScoreSheetEntryForm({ setM, students: propStudents, onViewTestRoll, initialTarget, requireRegistration = false, assignedClasses, onRegister, unassignedMarks }) {
  const store = usePortalData();
  const { academicSettings, onboardedStudents, saveScoreSheetEntry, results, classLevels = [] } = store;
  const [saving, setSaving] = useState(false);
  const dirty = useRef(false);
  const hydratedKey = useRef('');
  const [saveNotice, setSaveNotice] = useState('');
  const [saveError, setSaveError] = useState('');
  const students = Array.isArray(propStudents) ? propStudents : (onboardedStudents || []);

  const [studentSearch, setStudentSearch] = useState('');
  const [studentSort, setStudentSort] = useState('AZ'); // 'AZ' | 'ZA' | 'Class'

  const initialStudent = students[0] || { fullName: '', studentId: '' };
  const initialDetected = detectStudentClassAndSub(initialStudent);

  const [selectedStudent, setSelectedStudent] = useState(initialStudent);
  const [cls, setCls] = useState(canonicalSchoolClass(initialDetected.classLevel || 'Basic 1'));
  const [subClass, setSubClass] = useState(normalizeSubClass(initialDetected.classLevel || 'Basic 1', initialDetected.subClassLevel || 'A'));
  const [customSubClasses, setCustomSubClasses] = useState([]);

  const appliedTarget = useRef(null);
  // Sync when initialTarget is passed (e.g. from Grades view "Edit in Score Sheet")
  useEffect(() => {
    if (!initialTarget || appliedTarget.current === initialTarget || !students.length) return;
    appliedTarget.current = initialTarget;
    if (initialTarget.classLevel) setCls(canonicalSchoolClass(initialTarget.classLevel));
    if (initialTarget.subClass) setSubClass(canonicalSchoolClass(initialTarget.subClass));
    if (initialTarget.year) { periodTouched.current.year = true; setYear(initialTarget.year); }
    if (initialTarget.term) { periodTouched.current.term = true; setTerm(initialTarget.term); }
    if (initialTarget.subject) setSubject(initialTarget.subject);
    if (initialTarget.studentId || initialTarget.studentName) {
      const matches = students.filter(s => initialTarget.studentId
        ? [s.studentId, s.id].filter(Boolean).some(id => String(id) === String(initialTarget.studentId))
        : initialTarget.studentName && (s.fullName === initialTarget.studentName || s.name === initialTarget.studentName));
      setSelectedStudent(matches.length === 1 ? matches[0] : { fullName: '', studentId: '' });
    }
  }, [initialTarget, students]);

  const periodTouched = useRef({year:false,term:false});
  const [year, setYear] = useState(academicSettings?.academicYear || '');
  const [term, setTerm] = useState(academicSettings?.academicTerm || '');
  useEffect(() => {
    if (academicSettings?.academicYear && !periodTouched.current.year) setYear(academicSettings.academicYear);
    if (academicSettings?.academicTerm && !periodTouched.current.term) setTerm(academicSettings.academicTerm);
  }, [academicSettings?.academicYear, academicSettings?.academicTerm]);
  const [requestedSubject, setSubject] = useState('');
  const [category, setCategory] = useState('Core');
  const [instructor, setInstructor] = useState(getUserFullName() || '');
  const [examDate, setExamDate] = useState(new Date().toISOString().slice(0, 10));

  const [arrivalTest, setArrivalTest] = useState(0);
  const [test1, setTest1] = useState(0);
  const [test2, setTest2] = useState(0);
  const [test3, setTest3] = useState(0);
  const [examsScore, setExamsScore] = useState(0);
  const [applyGrade, setApplyGrade] = useState(true);
  const [teacherNote, setTeacherNote] = useState('');
  const [savedAt, setSavedAt] = useState('');

  const { levels, sections } = examClasses(assignedClasses, students, classLevels);
  const availableSubClasses = [...new Set([...sections(cls), ...customSubClasses])];
  const handleClassChange = level => {
    setStudentSearch('');
    setCustomSubClasses([]);
    setCls(level);
    setSubClass(sections(level)[0] || '');
  };

  // Assignments can arrive after the form mounts.
  useEffect(() => {
    if (!assignedClasses || !levels.length) return;
    if (!levels.includes(cls)) handleClassChange(levels[0]);
    else if (!availableSubClasses.includes(subClass)) setSubClass(availableSubClasses[0] || '');
  }, [cls, subClass, JSON.stringify(levels), JSON.stringify(availableSubClasses)]);

  const filteredStudents = useMemo(() => {
    let list = studentSearch.trim() ? [...(students || [])] : (students || []).filter((student) => studentMatchesSelectedClass(student, cls, subClass));
    if (studentSearch.trim()) {
      const q = studentSearch.toLowerCase();
      list = list.filter(s =>
        (s.fullName || s.name || '').toLowerCase().includes(q) ||
        (s.studentId || s.id || '').toLowerCase().includes(q) ||
        (s.level || '').toLowerCase().includes(q) ||
        (s.classSection || s.subClass || '').toLowerCase().includes(q)
      );
    }
    list.sort((a, b) => {
      if (studentSort === 'ZA') return (b.fullName || b.name || '').localeCompare(a.fullName || a.name || '');
      if (studentSort === 'Class') return (a.level || '').localeCompare(b.level || '') || (a.fullName || a.name || '').localeCompare(b.fullName || b.name || '');
      return (a.fullName || a.name || '').localeCompare(b.fullName || b.name || '');
    });
    return list;
  }, [students, cls, subClass, studentSearch, studentSort]);

  useEffect(() => {
    const currentKey = selectedStudent?.studentId || selectedStudent?.id || '';
    const stillVisible = filteredStudents.some((student) => (student.studentId || student.id) === currentKey);
    if (stillVisible) return;
    if (filteredStudents[0]) {
      setSelectedStudent(filteredStudents[0]);
      return;
    }
    if (currentKey) setSelectedStudent({ fullName: '', name: '', studentId: '' });
  }, [filteredStudents, selectedStudent]);

  useEffect(() => {
    if (!studentSearch.trim() || !(selectedStudent?.id || selectedStudent?.studentId)) return;
    const detected = detectStudentClassAndSub(selectedStudent);
    setCls(canonicalSchoolClass(detected.classLevel));
    setSubClass(normalizeSubClass(detected.classLevel, detected.subClassLevel));
  }, [studentSearch, selectedStudent]);

  const studentKey = selectedStudent.id || selectedStudent.studentId;
  const studentSelectKey = selectedStudent.studentId || selectedStudent.id;

  const subjects = scoreSubjects(store, getAuthUser() || {}, { requireRegistration, classLevel: cls, subClass, term, year }, selectedStudent);
  const subject = requestedSubject ? subjects.find(name => name.toLowerCase() === requestedSubject.toLowerCase()) || '' : subjects[0] || '';
  const savedEntry = findScoreEntry(results || [], selectedStudent, { subject, term, year });
  const scopeKey = JSON.stringify([studentKey, subject, term, year]);
  const [publishedConflicts, setPublishedConflicts] = useState(() => new Set());
  const published = isPublished(savedEntry) || publishedConflicts.has(scopeKey);
  const inputLocked = saving || published || !studentKey || !year || !term;
  const unavailable = inputLocked || !subject;
  const localMarks = useRef(new Map());
  const drafts = (unassignedMarks || localMarks).current;
  const draftKey = JSON.stringify([studentKey, cls, subClass, year, term]);
  const draft = drafts.get(draftKey);
  const [edited, setEdited] = useState(false);
  const appliedDraft = useRef(null);

  const loadMarks = record => {
    setArrivalTest(record?.arrivalTest ?? '');
    setTest1(record?.test1 ?? '');
    setTest2(record?.test2 ?? '');
    setTest3(record?.test3 ?? '');
    setExamsScore(record?.rawExamScore ?? '');
    setTeacherNote(record?.teacherNote ?? '');
  };

  useEffect(() => {
    const key = JSON.stringify([draftKey, subject]);
    const changedStudentOrPeriod = hydratedKey.current !== key;
    if (!published && dirty.current && !changedStudentOrPeriod) return;
    hydratedKey.current = key;
    dirty.current = false;
    setEdited(false);
    appliedDraft.current = null;
    loadMarks(subject ? savedEntry : drafts.get(draftKey));
    setSavedAt(savedEntry?.updatedAt || '');
    if (changedStudentOrPeriod) { setSaveNotice(''); setSaveError(''); }
  }, [published, savedEntry, draftKey, subject, drafts]);

  const editMark = (field, setter, value) => {
    dirty.current = true;
    setEdited(true);
    if (!subject) drafts.set(draftKey, { ...drafts.get(draftKey), [field]: value });
    setter(value);
  };

  const clampTest = value => value === '' ? '' : Number(value);
  const totalTest = [arrivalTest, test1, test2, test3].reduce((sum, value) => sum + (Number(value) || 0), 0);
  const classWeight = Number(academicSettings?.classTestWeight ?? 50);
  const examWeight = Number(academicSettings?.examWeight ?? 50);
  const test50 = Number((totalTest / CLASS_TEST_TOTAL_MAX * classWeight).toFixed(2));
  const exams50 = Number((Number(examsScore || 0) / 100 * examWeight).toFixed(2));
  const totalScore = test50 + exams50;
  const previewBand = { grade: proficiencyGrade(totalScore), remarks: proficiencyRemark(totalScore) };
  const completeMarks = [arrivalTest, test1, test2, test3, examsScore].every(value => value !== '' && value !== null && value !== undefined && Number.isFinite(Number(value)) && Number(value) >= 0 && Number(value) <= 100);
  const grade = completeMarks ? previewBand?.grade || '' : '';
  const remarks = completeMarks ? previewBand?.remarks || '' : 'Enter all class and exam marks to calculate the grade.';

  const buildEntry = (submitKind) => {
    const submittingExam = submitKind === 'exam';
    const keepExam = Boolean(savedEntry?.hasExamScore || savedEntry?.examSubmitted);
    const examRaw = submittingExam ? (Number(examsScore) || 0) : (keepExam ? (savedEntry.rawExamScore ?? savedEntry.examScore) : null);
    const examConverted = submittingExam ? exams50 : (keepExam ? savedEntry.examScoreConverted : null);
    return {
      submitKind,
      requireRegistration,
      studentId: selectedStudent.id || selectedStudent.studentId,
      studentName: selectedStudent.fullName || selectedStudent.name,
      classLevel: canonicalSchoolClass(cls),
      subClass: canonicalSchoolClass(subClass),
      subClassLevel: canonicalSchoolClass(subClass),
      classSection: canonicalSchoolClass(subClass),
      subject,
      category,
      examDate,
      arrivalTest: clampTest(arrivalTest),
      test1: clampTest(test1),
      test2: clampTest(test2),
      test3: clampTest(test3),
      classTestMax: CLASS_TEST_MAX,
      classTestTotalMax: CLASS_TEST_TOTAL_MAX,
      classTestTotal: totalTest,
      classScore: totalTest / CLASS_TEST_TOTAL_MAX * 100,
      examScore: examRaw,
      examScoreMax: 100,
      examScoreConverted: examConverted,

      teacherNote,
      term,
      year,
      instructor,
      hasClassScore: true,
      hasExamScore: submittingExam || keepExam,
    };
  };

  const saveScores = async (kind) => {
    if (saving || published) return;
    if (!subject || !year || !term) { setSaveError('Choose a registered subject, term and academic year.'); return; }
    if (!studentKey) { setSaveError('Select a student before saving.'); return; }
    if ([arrivalTest, test1, test2, test3].some(value => value === '' || !Number.isFinite(Number(value)) || Number(value) < 0 || Number(value) > CLASS_TEST_MAX)) { setSaveError('Enter all four class tests, each between 0 and 100.'); return; }
    if (kind === 'exam' && (examsScore === '' || !Number.isFinite(Number(examsScore)) || Number(examsScore) < 0 || Number(examsScore) > 100)) { setSaveError('Enter an exam mark between 0 and 100. Zero is a valid submitted score.'); return; }
    setSaving(true); setSaveError(''); setSaveNotice('');
    try {
      await persistStudentScores(saveScoreSheetEntry, buildEntry(kind));
      if (appliedDraft.current === draftKey) drafts.delete(draftKey);
      dirty.current = false;
      setSavedAt(new Date().toLocaleString());
      setSaveNotice(kind === 'exam' ? 'Exam score saved to the database for approval.' : 'Class scores saved to the database.');
    } catch (error) {
      if (/published score/i.test(error.message)) {
        setPublishedConflicts(keys => new Set(keys).add(scopeKey));
        setSaveError('This score was published. Check the term and year or request a correction from the administrator.');
        await store.refreshBackendData();
      } else setSaveError(error.message || 'Scores could not be saved. Your inputs remain available to retry.');
    }
    finally { setSaving(false); }
  };
  const saveClassScores = () => saveScores('class');
  const submitExamForApproval = () => saveScores('exam');

  return (
    <div inert={saving ? '' : undefined} onChange={() => { setSaveNotice(''); setSavedAt(''); }} style={{ background: '#f0f4f8', padding: 16, borderRadius: 6, fontSize: 12, boxSizing: 'border-box', overflowX: 'hidden', width: '100%' }}>
      <div style={{ background: '#38bdf8', color: '#0f172a', padding: '8px 14px', borderRadius: '4px 4px 0 0', fontWeight: 900, fontSize: 13, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span>Score Sheet [Entry] 📝 <span style={{ fontSize: 11.5, opacity: 0.9, fontWeight: 700, marginLeft: 8 }}>({cls} · {subClass})</span></span>
        <span>REMALJ Carewell Inspirational School</span>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '210px 1fr', gap: 16, background: '#fff', border: '1px solid #cbd5e1', padding: 16, borderRadius: '0 0 4px 4px', boxSizing: 'border-box' }}>
        <div style={{ borderRight: '1px solid #e2e8f0', paddingRight: 14 }}>
          <div style={{ marginBottom: 8 }}>
            <label style={{ fontSize: 11, fontWeight: 700, color: '#475569' }}>Class</label>
            <select aria-label="Class" value={cls} onChange={(e) => handleClassChange(e.target.value)} style={{ width: '100%', padding: 4, borderRadius: 4, border: '1px solid #cbd5e1' }}>
              {!levels.length && <option value="">No assigned classes</option>}
              {levels.map(level => <option key={level}>{level}</option>)}
            </select>
          </div>
          <div style={{ marginBottom: 8 }}>
            <label style={{ fontSize: 11, fontWeight: 700, color: '#475569' }}>Sub class level</label>
            <select
              aria-label="Sub class level" value={subClass}
              onChange={(e) => {
                const val = e.target.value;
                if (val === '__ADD_NEW__') {
                  const custom = window.prompt(`Enter new custom Sub-Class for ${cls} (e.g. ${cls}A, ${cls}B):`);
                  if (custom && custom.trim()) {
                    const clean = custom.trim();
                    setCustomSubClasses(prev => [...prev, clean]);
                    setSubClass(clean);
                  }
                } else {
                  setSubClass(val);
                }
              }}
              style={{ width: '100%', padding: 4, borderRadius: 4, border: '1px solid #cbd5e1', fontWeight: 600, color: '#0f3a4b' }}
            >
              {availableSubClasses.map(sc => (
                <option key={sc} value={sc}>{sc}</option>
              ))}
              {!assignedClasses && <option value="__ADD_NEW__">➕ Add Custom Sub-Class...</option>}
            </select>
          </div>
          <div style={{ marginBottom: 8 }}>
            <label style={{ fontSize: 11, fontWeight: 700, color: '#475569' }}>Academic year</label>
            <select value={year} onChange={(e) => {periodTouched.current.year=true;setYear(e.target.value);}} style={{ width: '100%', padding: 4, borderRadius: 4, border: '1px solid #cbd5e1' }}>
              {Array.from(new Set([academicSettings?.academicYear, year, ...(results || []).map(r => r.year)].filter(Boolean))).map(value => <option key={value}>{value}</option>)}
            </select>
          </div>
          <div style={{ marginBottom: 8 }}>
            <label style={{ fontSize: 11, fontWeight: 700, color: '#475569' }}>Academic term</label>
            <select value={term} onChange={(e) => {periodTouched.current.term=true;setTerm(e.target.value);}} style={{ width: '100%', padding: 4, borderRadius: 4, border: '1px solid #cbd5e1' }}>
              {Array.from(new Set([academicSettings?.academicTerm, term, 'Term 1', 'Term 2', 'Term 3', ...(results || []).map(r => r.term)].filter(Boolean))).map(value => <option key={value}>{value}</option>)}
            </select>
          </div>
          <div style={{ marginBottom: 8 }}>
            <label style={{ fontSize: 11, fontWeight: 700, color: '#475569' }}>Subject title</label>
            <select aria-label="Subject title" disabled={saving || !subjects.length} value={subject} onChange={(e) => setSubject(e.target.value)} style={{ width: '100%', padding: 4, borderRadius: 4, border: '1px solid #cbd5e1' }}>
              {!subject && <option value="">{subjects.length ? 'Select registered subject' : 'No registered subjects'}</option>}
              {subjects.map(value => <option key={value}>{value}</option>)}
            </select>
          </div>
          <div style={{ marginBottom: 8 }}>
            <label style={{ fontSize: 11, fontWeight: 700, color: '#475569' }}>Category</label>
            <input type="text" value={category} onChange={(e) => setCategory(e.target.value)} style={{ width: '100%', padding: 4, borderRadius: 4, border: '1px solid #cbd5e1' }} />
          </div>
          <div style={{ marginBottom: 12 }}>
            <label style={{ fontSize: 11, fontWeight: 700, color: '#475569' }}>Instructor</label>
            <input type="text" value={instructor} onChange={(e) => setInstructor(e.target.value)} style={{ width: '100%', padding: 4, borderRadius: 4, border: '1px solid #cbd5e1' }} />
          </div>

          {/* Student Photo Preview Box */}
          <div style={{ width: 110, height: 120, margin: '10px auto', border: '1px dashed #94a3b8', background: '#f8fafc', borderRadius: 6, overflow: 'hidden', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', position: 'relative' }}>
            {selectedStudent.photo || selectedStudent.passportPhoto ? (
              <img src={selectedStudent.photo || selectedStudent.passportPhoto} alt={selectedStudent.fullName} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
            ) : (
              <div style={{ textAlign: 'center', color: '#64748b', fontSize: 10, padding: 4 }}>
                <div style={{ width: 44, height: 44, borderRadius: '50%', background: '#cbd5e1', margin: '0 auto 4px auto', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 18 }}>👤</div>
                <span>Student Photo</span>
              </div>
            )}
          </div>
        </div>

        <div>
          <div style={{ display: 'grid', gridTemplateColumns: '110px 90px 2.2fr 1.3fr', gap: 10, marginBottom: 16, alignItems: 'flex-start' }}>
            <div>
              <label style={{ fontSize: 10.5, fontWeight: 800, color: '#475569', display: 'block', marginBottom: 2 }}>Enrollment ID</label>
              <input type="text" value={selectedStudent.studentId || selectedStudent.id || ''} readOnly style={{ width: '100%', padding: '5px 8px', background: '#f1f5f9', border: '1px solid #cbd5e1', borderRadius: 4, fontWeight: 700, fontSize: 11.5 }} />
            </div>
            <div>
              <label style={{ fontSize: 10.5, fontWeight: 800, color: '#475569', display: 'block', marginBottom: 2 }}>Index N/o.</label>
              <input type="text" value="IX-104" readOnly style={{ width: '100%', padding: '5px 8px', background: '#f1f5f9', border: '1px solid #cbd5e1', borderRadius: 4, fontSize: 11.5 }} />
            </div>
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 2 }}>
                <label style={{ fontSize: 10.5, fontWeight: 800, color: '#475569', whiteSpace: 'nowrap' }}>Student's Name</label>
                <select
                  value={studentSort}
                  onChange={(e) => setStudentSort(e.target.value)}
                  style={{ fontSize: 9.5, padding: '1px 3px', borderRadius: 3, border: '1px solid #cbd5e1', cursor: 'pointer', background: '#e0f2fe', fontWeight: 800, color: '#0369a1' }}
                >
                  <option value="AZ">Sort: A-Z</option>
                  <option value="ZA">Sort: Z-A</option>
                  <option value="Class">Sort: Class</option>
                </select>
              </div>
              <input
                type="text"
                placeholder="🔍 Search name or ID..."
                value={studentSearch}
                onChange={(e) => setStudentSearch(e.target.value)}
                style={{ width: '100%', padding: '3px 6px', border: '1px solid #0f3a4b', borderRadius: 4, fontSize: 11, marginBottom: 4, background: '#f8fafc' }}
              />
              <select
                value={filteredStudents.some(student => String(student.studentId || student.id) === String(studentSelectKey)) ? studentSelectKey : ''}
                onChange={(e) => {
                  const s = filteredStudents.find(x => String(x.studentId || x.id) === e.target.value);
                  if (s) setSelectedStudent(s);
                }}
                style={{ width: '100%', minWidth: 220, padding: '5px 8px', border: '1px solid #0f3a4b', borderRadius: 4, fontWeight: 800, fontSize: 12, background: '#ffffff', color: '#0f3a4b' }}
              >
                {filteredStudents.length === 0 && <option value="">No students in {cls} · {subClass}</option>}
                {filteredStudents.map(s => {
                  const subTag = s.classSection || s.subClass ? ` · ${s.classSection || s.subClass}` : (s.level ? ` · ${s.level}` : '');
                  return (
                    <option key={s.id || s.studentId} value={s.studentId || s.id}>
                      {s.fullName || s.name} ({s.studentId || s.id}){subTag}
                    </option>
                  );
                })}
              </select>
            </div>
            <div>
              <label style={{ fontSize: 10.5, fontWeight: 800, color: '#475569', display: 'block', marginBottom: 2, whiteSpace: 'nowrap' }}>Date Exams taken</label>
              <input
                type="date"
                value={examDate}
                onChange={(e) => setExamDate(e.target.value)}
                style={{ width: '100%', padding: '4px 6px', border: '1px solid #0f3a4b', borderRadius: 4, fontWeight: 700, fontSize: 12, background: '#ffffff', cursor: 'pointer' }}
              />
            </div>
          </div>

          {studentKey && !subject && (
            <p role="status" style={{background:'#fff7df',color:'#78420c',padding:12,marginBottom:12}}>
              <strong>Draft only.</strong> You can enter marks now. {subjects.length
                ? 'Select a registered subject'
                : 'Register a subject for this learner and period'} before saving or submitting.
              Draft marks are lost on refresh or sign-out.
            </p>
          )}
          {draft && subject && !published && !savedEntry && !edited && (
            <button type="button" style={{padding:10,marginBottom:12}} onClick={() => {
              loadMarks(draft);
              dirty.current = true;
              appliedDraft.current = draftKey;
              setEdited(true);
            }}>Use draft marks for {subject}</button>
          )}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
            <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', padding: 12, borderRadius: 6 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, borderBottom: '1px solid #cbd5e1', paddingBottom: 4 }}>
                <span style={{ fontWeight: 800, fontSize: 11, color: '#0f3a4b' }}>Class tests (each / {CLASS_TEST_MAX})</span>
                <span style={{ fontSize: 10, fontWeight: 800, color: '#92400e', background: '#fef3c7', padding: '2px 6px', borderRadius: 99 }}>Total / {CLASS_TEST_TOTAL_MAX}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                <span style={{ fontSize: 11 }}>Arrival test (/100):</span>
                <input aria-label="Arrival test" disabled={inputLocked} type="number" step="any" min={0} max={CLASS_TEST_MAX} value={arrivalTest} onChange={(e) => editMark('arrivalTest', setArrivalTest, clampTest(e.target.value))} style={{ width: 80, padding: 3, border: '1px solid #cbd5e1', borderRadius: 4, textAlign: 'right' }} />
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                <span style={{ fontSize: 11 }}>Class test 1 (/100):</span>
                <input aria-label="Class test 1" disabled={inputLocked} type="number" step="any" min={0} max={CLASS_TEST_MAX} value={test1} onChange={(e) => editMark('test1', setTest1, clampTest(e.target.value))} style={{ width: 80, padding: 3, border: '1px solid #cbd5e1', borderRadius: 4, textAlign: 'right' }} />
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                <span style={{ fontSize: 11 }}>Class test 2 (/100):</span>
                <input aria-label="Class test 2" disabled={inputLocked} type="number" step="any" min={0} max={CLASS_TEST_MAX} value={test2} onChange={(e) => editMark('test2', setTest2, clampTest(e.target.value))} style={{ width: 80, padding: 3, border: '1px solid #cbd5e1', borderRadius: 4, textAlign: 'right' }} />
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                <span style={{ fontSize: 11 }}>Class test 3 (/100):</span>
                <input aria-label="Class test 3" disabled={inputLocked} type="number" step="any" min={0} max={CLASS_TEST_MAX} value={test3} onChange={(e) => editMark('test3', setTest3, clampTest(e.target.value))} style={{ width: 80, padding: 3, border: '1px solid #cbd5e1', borderRadius: 4, textAlign: 'right' }} />
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, fontWeight: 700, background: '#fef3c7', padding: '4px 6px', borderRadius: 4 }}>
                <span style={{ fontSize: 11 }}>Total Class test (/400):</span>
                <span>{totalTest} / {CLASS_TEST_TOTAL_MAX}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontWeight: 800, background: '#fed7aa', padding: '4px 6px', borderRadius: 4 }}>
                <span style={{ fontSize: 11 }}>Class contribution preview ({classWeight}%):</span>
                <span>{test50} / {classWeight}</span>
              </div>
            </div>

            <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', padding: 12, borderRadius: 6 }}>
              <div style={{ fontWeight: 800, fontSize: 11, color: '#0f3a4b', marginBottom: 8, borderBottom: '1px solid #cbd5e1', paddingBottom: 4 }}>Exams score</div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <span style={{ fontSize: 11 }}>Exams score (100):</span>
                <input aria-label="Exam score" disabled={inputLocked} type="number" step="any" min={0} max={100} value={examsScore} onChange={(e) => editMark('rawExamScore', setExamsScore, clampTest(e.target.value))} style={{ width: 80, padding: 4, border: '1px solid #cbd5e1', borderRadius: 4, textAlign: 'right', fontWeight: 700 }} />
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontWeight: 800, background: '#fed7aa', padding: '6px 8px', borderRadius: 4, marginBottom: 12 }}>
                <span style={{ fontSize: 11 }}>Exam contribution preview ({examWeight}%):</span>
                <span>{exams50} / {examWeight}</span>
              </div>

              <div style={{ fontWeight: 800, fontSize: 11, color: '#0f3a4b', marginBottom: 4 }}>Scores summary</div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontWeight: 900, background: '#fed7aa', padding: '8px 10px', borderRadius: 4, fontSize: 13, color: '#9a3412' }}>
                <span>Unsaved total preview:</span>
                <span>{totalScore} / 100</span>
              </div>
            </div>
          </div>

          {completeMarks && <p>School grading preview: Grade {grade} · {remarks} (unsaved; official grade comes from the backend).</p>}
          {studentKey && !subjects.length && onRegister && (
            <button type="button" onClick={() => onRegister({ classLevel: cls, subClass, year, term, studentId: studentKey })}
              style={{ padding: '8px 12px', border: 0, borderRadius: 6, background: '#075985', color: 'white', cursor: 'pointer' }}>
              Open Exam Registration for {subClass || cls}
            </button>
          )}
          {published && <p role="status">Published score · View only. Check the term and year or request a correction from the administrator.</p>}
          {savedEntry?.status === 'Declined' && <p role="status">Correct the marks and resubmit for approval. {savedEntry.declineNote}</p>}
          {savedEntry && <p role="status">Last database result: {savedEntry.hasExamScore ? `${savedEntry.score ?? 'Not available'} / 100 · Grade ${savedEntry.grade || 'Not available'}` : 'Class score recorded · Exam not submitted'} ({savedEntry.status})</p>}
          <div style={{ marginTop: 14, background: '#f8fafc', border: '1px solid #e2e8f0', padding: 12, borderRadius: 6 }}>
            <div style={{ fontWeight: 800, fontSize: 11, color: '#0f3a4b', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 6 }}>
              <span>Grading</span>
              <label style={{ fontSize: 11, fontWeight: 600, marginLeft: 10 }}>
                <input type="checkbox" checked={applyGrade} onChange={(e) => setApplyGrade(e.target.checked)} /> Apply grade marks?
              </label>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 160px', gap: 12, alignItems: 'start' }}>
              <div>
                <label style={{ fontSize: 10, fontWeight: 700 }}>Grade</label>
                <input type="text" value={applyGrade ? grade : ''} readOnly style={{ width: '100%', padding: 6, background: '#fed7aa', border: '1px solid #fdba74', borderRadius: 4, fontWeight: 800 }} />
              </div>
              <div>
                <label style={{ fontSize: 10, fontWeight: 700 }}>Remarks</label>
                <input type="text" value={applyGrade ? remarks : ''} readOnly style={{ width: '100%', padding: 6, background: '#fed7aa', border: '1px solid #fdba74', borderRadius: 4, fontWeight: 800 }} />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <button
                  type="button"
                  disabled={unavailable || savedEntry?.status === 'Declined'}
                  onClick={(e) => {
                    e.preventDefault();
                    saveClassScores();
                  }}
                  style={{ padding: '6px 12px', background: '#dcfce7', border: '1px solid #16a34a', borderRadius: 4, fontWeight: 800, color: '#166534', cursor: 'pointer' }}
                >
                  Save class scores
                </button>
                {/* Class scores skip Head Admin approval */}
                <button
                  type="button"
                  disabled={unavailable}
                  onClick={(e) => {
                    e.preventDefault();
                    submitExamForApproval();
                  }}
                  style={{ padding: '6px 12px', background: '#e0e7ff', border: '1px solid #6366f1', borderRadius: 4, fontWeight: 800, color: '#3730a3', cursor: 'pointer' }}
                >
                  Submit exam for approval
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (typeof onViewTestRoll === 'function') {
                      onViewTestRoll({
                        classLevel: canonicalSchoolClass(cls),
                        subClass,
                        studentId: selectedStudent.studentId || selectedStudent.id,
                        studentName: selectedStudent.fullName || selectedStudent.name,
                        subject,
                        term,
                        year
                      });
                    } else {
                      alert(`Test Roll for ${cls} · ${subClass} (${subject}): ${selectedStudent.fullName || selectedStudent.name} - Score ${totalScore}% (Grade ${grade})`);
                    }
                  }}
                  title="View test roll and student grades for this class"
                  style={{ padding: '6px 12px', background: '#312e81', border: '1px solid #4338ca', borderRadius: 4, fontWeight: 800, color: '#ffffff', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                >
                  📊 View Test Roll
                </button>
              </div>
            </div>
            <div style={{ marginTop: 12 }}>
              <label style={{ fontSize: 10, fontWeight: 700, display: 'block', marginBottom: 4 }}>Teacher comment / note (editable per student)</label>
              <textarea
                disabled={inputLocked} value={teacherNote}
                onChange={(e) => editMark('teacherNote', setTeacherNote, e.target.value)}
                placeholder="Write a comment on this student's performance, effort, or areas to improve..."
                rows={3}
                style={{ width: '100%', padding: 8, border: '1px solid #cbd5e1', borderRadius: 4, fontSize: 12, resize: 'vertical', fontFamily: 'inherit', boxSizing: 'border-box' }}
              />
              {saveNotice ? (
                <div style={{ marginTop: 6, fontSize: 11, color: '#166534', fontWeight: 700, background: '#dcfce7', padding: '6px 8px', borderRadius: 4 }}>
                  {saveNotice}
                </div>
              ) : null}
              {saveError ? (
                <div style={{ marginTop: 6, fontSize: 11, color: '#b91c1c', fontWeight: 700, background: '#fee2e2', padding: '6px 8px', borderRadius: 4 }}>
                  {saveError}
                </div>
              ) : null}
              {savedAt && !published ? (
                <div style={{ marginTop: 4, fontSize: 10, color: '#166534', fontWeight: 700 }}>
                  Last saved {savedAt}. Reopen this student, subject, term and year to edit. Class scores save immediately; exam scores wait for Head Admin approval.
                </div>
              ) : null}
            </div>
          </div>

          <div style={{ marginTop: 12, display: 'flex', justifyContent: 'flex-end' }}>
            <button
              type="button"
              onClick={() => {
                const idx = filteredStudents.findIndex(s => String(s.id || s.studentId) === String(studentKey));
                if (idx >= 0 && idx < filteredStudents.length - 1) {
                  setSelectedStudent(filteredStudents[idx + 1]);
                }
              }}
              style={{ padding: '10px 24px', background: '#e2e8f0', border: '1px solid #94a3b8', borderRadius: 4, fontWeight: 900, fontSize: 13, cursor: 'pointer' }}
            >
              Next &gt;&gt;
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
