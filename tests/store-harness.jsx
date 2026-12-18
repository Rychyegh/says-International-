import AdminPortal from '../src/portals/AdminPortal';
import TeacherPortal from '../src/portals/TeacherPortal';
import AssessmentReports from '../src/components/Academic/AssessmentReports';
import ClassTeacherReports from '../src/components/Academic/ClassTeacherReports';
import ParentPortal from '../src/portals/ParentPortal';
import StudentPortal from '../src/portals/StudentPortal';
import { ParentReports } from '../src/components/ReportWorkflow/ReportWorkflow';
import BusTracker from '../src/components/BusTracker/BusTracker';
import AttendanceControlTable from '../src/components/Attendance/AttendanceControlTable';
import OfficialApplicationForm from '../src/components/Onboarding/OfficialApplicationForm';
import PayPVForm from '../src/components/Finance/PayPVForm';
import UserAccessControl from '../src/components/AccessControl/UserAccessControl';
import AccountantPortal, { SimsModalRenderer } from '../src/portals/AccountantPortal';
import { TimetableManager, PublishedTimetable } from '../src/components/Academic/Timetable';
import SubmitPVRequest from '../src/components/Finance/SubmitPVRequest';
import ApprovePVForm from '../src/components/Finance/ApprovePVForm';
import AcademicSettingsManager from '../src/components/Academic/AcademicSettingsManager';
import ScoreSheetEntryForm from '../src/components/ScoreSheet/ScoreSheetEntryForm';
import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { PortalDataProvider, usePortalData, studentsAreSamePerson } from '../src/data/PortalStore';
import { getAuthUser, setAuthToken, setAuthUser } from '../src/services/api';
function AccountantDialogProbe() {
 const [modal,setModal]=useState({category:'Accounts',link:'Academic Settings'});
 return modal ? <SimsModalRenderer modalData={modal} setModalData={setModal} onClose={()=>setModal(null)} onSubmit={()=>{throw new Error('Nested form reached generic handler');}} students={[]} /> : <p>Accountant dialog closed</p>;
}
function Probe() {
  const data = usePortalData();
  useEffect(() => { window.testStore = data; }, [data]);
  const view = new URLSearchParams(location.search).get('view');
  if (view === 'payroll-admin' || view === 'score-admin') return <AdminPortal initialAdminRole={getAuthUser()?.role} />;
  if (view === 'class-terminal') return <AssessmentReports title="Print Class terminal report" />;
  if (view === 'individual-terminal') return <AssessmentReports title="Print Individual terminal report" />;
  return view === 'teacher-classes' ? <TeacherPortal /> : view === 'consolidated' ? <AssessmentReports title="Print Consolidated Subject Based Assessments" /> : view === 'assessment-reports' ? <AssessmentReports title="Print Subject Based Assessments" /> : view === 'terminal-reports' ? <ClassTeacherReports classes={['Nursery 1A']} students={data.onboardedStudents} /> : view === 'parent' ? <ParentPortal /> : view === 'student' ? <StudentPortal /> : view === 'reports' ? <ParentReports child={{name:'Learner',studentId:'CODE',databaseStudentId:'11111111-1111-4111-8111-111111111111'}} /> : view === 'transport' ? <BusTracker /> : view === 'attendance' ? <AttendanceControlTable /> : view === 'application' ? <OfficialApplicationForm /> : view === 'accounts-dialog' ? <AccountantDialogProbe /> : view === 'pay-pv' ? <PayPVForm /> : view === 'uac' ? <div style={{ transform: 'translateY(0)', minHeight: 3000 }}><UserAccessControl /></div> : view === 'accounts' ? <AccountantPortal /> : view === 'timetable' ? <TimetableManager /> : view === 'published-timetable' ? <PublishedTimetable /> : view === 'pv' ? <SubmitPVRequest /> : view === 'approve' ? <ApprovePVForm /> : view === 'settings' ? <AcademicSettingsManager inline /> : view === 'scores' ? <ScoreSheetEntryForm /> : <p>Database integration test harness</p>;
}
let mountVersion = 0;
const root = createRoot(document.getElementById('root'));
window.mountStore = (role = 'accountant', enabled = true, userId = 'test-user', userData = {}) => {
  window.testStore = undefined;
  setAuthToken('eyJ-test-token');setAuthUser({...userData,id:userId,role});
  root.render(<PortalDataProvider key={`${role}-${enabled}-${++mountVersion}`} enabled={enabled}><Probe /></PortalDataProvider>);
};
window.mountStore('accountant', new URLSearchParams(location.search).has('enabled'));

window.studentsAreSamePerson = studentsAreSamePerson;
