import test from 'node:test';
import assert from 'node:assert/strict';
import { canApproveScore, scoreSubjects, findScoreEntry, isPublished } from '../src/lib/scoreScope.js';
import { normalizeAssessment } from '../src/lib/assessmentRules.js';
import { catalogNames } from '../src/lib/catalogNames.js';

const learner = { id: 'learner-1', studentId: 'S001' };
const scope = { classLevel: 'Kindergarten 2', subClass: 'Kindergarten 2A', subject: 'Math', year: '2026/2027', term: 'Term 1' };

test('published sheets are identified by learner, subject and period even with an opaque database key', () => {
  const published = normalizeAssessment({ scores: [{
    id: 'record', entry_key: 'opaque', student_id: 'S001', academic_year: '2026-2027',
    term: '1st Term', subject: 'MATH', is_published: true
  }] });
  assert.equal(published.entryKey, 'opaque');
  const draft = { ...scope, studentId: learner.id, status: 'Unapproved' };
  assert.equal(isPublished(draft), false);
  assert.ok(isPublished(findScoreEntry([draft, published], learner, scope)));
  for (const change of [{ term: 'Term 2' }, { year: '2025/2026' }, { subject: 'English' }]) {
    assert.equal(findScoreEntry([published], learner, { ...scope, ...change }), undefined);
  }
  assert.equal(findScoreEntry([published], { id: 'other' }, scope), undefined);
});

test('only active catalog subjects for this teacher, class and learner appear', () => {
  const subjects = catalogNames({ subjects: ['Math', 'English', 'Art', 'Science', { name: 'History', is_active: false }] });
  const teacher = { role: 'teacher', id: 'teacher', email: 'staff@example.org' };
  const allocation = { userId: teacher.id, subjects, allocationClass: 'KG 2A' };
  const store = { subjects, teachingAssignments: [
    { ...allocation, allocatedSubject: 'Math' },
    { ...allocation, allocatedSubject: 'English' },
    { ...allocation, allocationClass: 'KG 2B', allocatedSubject: 'Art' },
    { ...allocation, userId: 'another', email: teacher.email, allocatedSubject: 'Science' }
  ] };
  assert.deepEqual(scoreSubjects(store, teacher, scope), []);
  store.examRegistrations = [
    { ...scope, studentId: learner.id, subjects: ['Math', 'History', 'Removed'] },
    { ...scope, studentId: 'other', subjects: ['English'] }
  ];
  assert.deepEqual(scoreSubjects(store, teacher, scope), ['Math', 'English']);
  assert.deepEqual(scoreSubjects(store, teacher, scope, learner), ['Math']);
  assert.deepEqual(scoreSubjects(store, teacher, { ...scope, term: 'Term 2' }, learner), []);
  assert.deepEqual(scoreSubjects(store, teacher, scope, {id:'unregistered'}), []);
  assert.deepEqual(scoreSubjects({...store,syncErrors:{examRegsRes:'offline'}}, teacher, scope, learner), []);
  for (const patch of [{status:'Cancelled'}, {subClass:'B'}, {academicYear:'2025/2026',year:''}, {subjects:[]}]) {
    const examRegistrations = [{...store.examRegistrations[0], ...patch}];
    assert.deepEqual(scoreSubjects({...store,examRegistrations}, teacher, scope, learner), []);
  }
  assert.deepEqual(scoreSubjects({ ...store, subjects: [] }, teacher, scope, learner), []);
});

test('only resubmitted pending exam marks can return to the approval queue', () => {
  const pending = { status:'Pending Approval', hasExamScore:true, examScore:0 };
  assert.ok(canApproveScore(pending));
  for (const change of [{status:'Declined'}, {status:'Published'}, {status:'Approved'}, {status:'Draft'},
    {isPublished:true}, {declineNote:'Correct the mark'}, {hasExamScore:false}]) {
    assert.equal(canApproveScore({...pending, ...change}), false);
  }
});
