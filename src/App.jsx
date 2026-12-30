import SchoolLoading from './components/School/SchoolLoading';
import { sessionRoleAllowed } from './lib/sessionVerification.js';
import React, { useState, useEffect } from 'react';
import { HashRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import Topbar from './components/Topbar/Topbar';
import SchoolHome from './components/School/SchoolHome';
import LoginPage from './components/Login/LoginPage';
import TeacherPortal from './portals/TeacherPortal';
import PreschoolPortal from './portals/PreschoolPortal';
import ParentPortal from './portals/ParentPortal';
import StudentPortal from './portals/StudentPortal';
import AdminPortal from './portals/AdminPortal';
import AccountantPortal from './portals/AccountantPortal';
import { PortalDataProvider } from './data/PortalStore';
import { api, verifiedTeacherProfile, getAuthToken, getAuthUser, setAuthUser, clearPrivateCache, SESSION_REVISION, SIGN_IN_AGAIN } from './services/api';
import './App.css';

const REQUIRES_AUTH = ['admin', 'accountant', 'parent', 'teacher', 'student'];

const PORTAL_DEFAULT_NAV = {
  admin: 'Dashboard',
  teacher: 'Dashboard',
  parent: 'Dashboard',
  student: 'My Dashboard',
  accountant: 'Financial Overview',
};

function openPortalOnDashboard(portalKey) {
  const nav = PORTAL_DEFAULT_NAV[portalKey] || 'Dashboard';
  try {
    localStorage.setItem(`says_${portalKey}_active_nav`, nav);
  } catch (e) {}
}

function AppRoutes() {
  const location = useLocation();
  const activePortal = location.pathname.split('/')[1];
  const [access, setAccess] = useState(null);
  const [sessionError, setSessionError] = useState('');
  const [sessionRetry, setSessionRetry] = useState(0);
  const [challenge, setChallenge] = useState(null);
  const [prompt, setPrompt] = useState(false);
  const [checking, setChecking] = useState(Boolean(getAuthToken()));
  const token = getAuthToken();
  const isAuthed = Boolean(token && access?.token === token && access.portal === activePortal);
  const adminRole = isAuthed && activePortal === 'admin' ? access.role : null;

  useEffect(() => {
    let generation = 0;
    let observed = getAuthToken();
    let revision = localStorage.getItem(SESSION_REVISION);
    async function verify(force = false) {
      const current = getAuthToken();
      const latest = localStorage.getItem(SESSION_REVISION);
      const changed = observed !== current || latest !== revision;
      if (changed || !current && force) {
        clearPrivateCache();
        setChallenge(null);
      }
      observed = current;
      revision = latest;
      const seq = ++generation;
      if (force || changed || !current) {
        setAccess(null);
        setSessionError('');
        setChecking(Boolean(current));
      }
      if (!current || !REQUIRES_AUTH.includes(activePortal)) {
        setChecking(false);
        if (!current && (changed || force)) setPrompt(latest?.startsWith('expired:') || (changed && !latest?.startsWith('logout:')));
        return;
      }
      const previous = getAuthUser();
      try {
        const session = await api.getVerifiedSession();
        if (seq !== generation || current !== getAuthToken()) return;
        const role = session.user.role || session.user.portalRole;
        if (previous?.id && previous.id !== session.user.id) {
          api.logout();
          setPrompt(true);
          return;
        }
        if (!sessionRoleAllowed(activePortal, role)) {
          setAccess(null);
          setPrompt(false);
          return;
        }
        if (session.requiresSecondFactor || session.user.requiresSecondFactor === true) {
          api.logout();
          if (['admin','accountant'].includes(activePortal))
            setChallenge({token:current, id:session.user.id, portal:activePortal, setup:Boolean(session.pinSetupRequired)});
          else setPrompt(true);
          return;
        }
        const verified = { ...session.user, role, requiresSecondFactor:false };
        const user = activePortal === 'teacher' ? verifiedTeacherProfile(verified, previous) : verified;
        if (activePortal === 'admin') {
          user.adminRole = role;
          localStorage.setItem('says_admin_role', role);
        }
        if (role === 'sub_admin') {
          const profile = await api.getBillingProfile().catch(() => null);
          if (seq !== generation || current !== getAuthToken()) return;
          const valid = profile?.role === role && (!profile.id || profile.id === user.id) && profile.is_active !== false;
          user.billing_all_classes = valid && profile.billing_all_classes === true;
          const assignment = valid ? profile.main_class ?? profile.mainClass : null;
          user.main_class = user.mainClass = assignment === '@billing:creche-basic9:v1' ? '' : assignment || '';
        }
        if (JSON.stringify(user) !== JSON.stringify(previous)) setAuthUser(user);
        setSessionError('');
        setPrompt(false);
        setAccess({token:current, portal:activePortal, role, id:user.id, revision:latest});
      } catch (error) {
        if (seq !== generation || current !== getAuthToken()) return;
        setAccess(null);
        if (error.status !== 403) setSessionError(error.message);
        else setSessionError('This account cannot access the portal.');
      } finally {
        if (seq === generation) setChecking(false);
      }
    }
    const changed = () => verify(true);
    const storage = event => {
      if ((event.key === SESSION_REVISION || event.key === 'auth_token' || event.key === null)
        && (observed !== getAuthToken() || revision !== localStorage.getItem(SESSION_REVISION))) changed();
    };
    const focus = () => verify();
    const restore = event => { if (event.persisted) verify(true); };
    const hide = event => {
      if (event.persisted) {
        generation++;
        setAccess(null);
        setChecking(true);
      }
    };
    const promptLogin = () => {
      const pending = getAuthToken();
      const previous = getAuthUser();
      if (pending) api.logout();
      setPrompt(true);
      if (pending && previous?.id && ['admin','accountant'].includes(activePortal)) {
        const seq = generation;
        api.getVerifiedSession(pending).then(session => {
          if (seq !== generation || session.user.id !== previous.id || !sessionRoleAllowed(activePortal, session.user.role)) return;
          if (session.requiresSecondFactor || session.user.requiresSecondFactor === true)
            setChallenge({token:pending, id:previous.id, portal:activePortal, setup:Boolean(session.pinSetupRequired)});
        }).catch(() => {});
      }
    };
    window.addEventListener('storage', storage);
    window.addEventListener('says_session_changed', changed);
    window.addEventListener('says_reauthenticate', promptLogin);
    window.addEventListener('focus', focus);
    window.addEventListener('pageshow', restore);
    window.addEventListener('pagehide', hide);
    setChallenge(null);
    verify(true);
    return () => {
      generation++;
      window.removeEventListener('storage', storage);
      window.removeEventListener('says_session_changed', changed);
      window.removeEventListener('says_reauthenticate', promptLogin);
      window.removeEventListener('focus', focus);
      window.removeEventListener('pageshow', restore);
      window.removeEventListener('pagehide', hide);
    };
  }, [activePortal, sessionRetry]);

  const handleSignOut = () => {
    if (access?.token === getAuthToken()) api.logout();
  };

  // Automatic Inactivity Logout (5 minutes timeout)
  const [inactivityWarning, setInactivityWarning] = useState(false);
  const [logoutNotice, setLogoutNotice] = useState('');

  useEffect(() => {
    if (!isAuthed) return;

    let warningTimer = null;
    let logoutTimer = null;

    const INACTIVITY_TIMEOUT = 5 * 60 * 1000; // 5 minutes
    const WARNING_TIMEOUT = 4.5 * 60 * 1000; // 4 minutes 30 seconds

    const resetInactivityTimer = () => {
      if (warningTimer) clearTimeout(warningTimer);
      if (logoutTimer) clearTimeout(logoutTimer);
      setInactivityWarning(false);

      warningTimer = setTimeout(() => {
        setInactivityWarning(true);
      }, WARNING_TIMEOUT);

      logoutTimer = setTimeout(() => {
        handleSignOut();
        setInactivityWarning(false);
        setLogoutNotice(`⏱️ Automatic Security Logout: You were automatically signed out from the ${activePortal.toUpperCase()} portal after 5 minutes of inactivity for institutional data security.`);
        setTimeout(() => setLogoutNotice(''), 10000);
      }, INACTIVITY_TIMEOUT);
    };

    const events = ['mousemove', 'mousedown', 'keydown', 'scroll', 'touchstart', 'click'];
    events.forEach(evt => window.addEventListener(evt, resetInactivityTimer));

    resetInactivityTimer();

    return () => {
      if (warningTimer) clearTimeout(warningTimer);
      if (logoutTimer) clearTimeout(logoutTimer);
      events.forEach(evt => window.removeEventListener(evt, resetInactivityTimer));
    };
  }, [isAuthed, activePortal, access?.token]);

  const renderPortalView = (portalKey, Component) => {
    if (checking || sessionError) return <SchoolLoading error={sessionError} onRetry={() => setSessionRetry(value => value + 1)}/>;
    if (!isAuthed || activePortal !== portalKey) return (
      <>
        {prompt && <p role="alert" style={{textAlign:'center', padding:12}}>{SIGN_IN_AGAIN}</p>}
        <LoginPage key={challenge ? 'challenge' : localStorage.getItem(SESSION_REVISION)}
          portal={portalKey} challenge={challenge?.portal === portalKey ? challenge : null}
          onLoginSuccess={() => { if (!challenge) openPortalOnDashboard(portalKey); }} />
      </>
    );
    if (portalKey === 'teacher' && ['preschool_teacher','preschool_head'].includes(getAuthUser()?.role)) return <PreschoolPortal />;
    return <Component onSignOut={handleSignOut} initialAdminRole={adminRole} />;
  };

  return (
    <PortalDataProvider key={`${activePortal}-${isAuthed ? access.revision || access.id : "guest"}`} enabled={Boolean(isAuthed)}>
    <div className="app" id="app-root">
      {location.pathname !== '/' && <Topbar
        activePortal={activePortal}
        isAuthed={isAuthed}
        onSignOut={handleSignOut}
        adminRole={isAuthed ? adminRole : null}
      />}

      {logoutNotice && (
        <div style={{
          background: '#fee2e2', border: '1px solid #fca5a5', color: '#991b1b',
          padding: '12px 20px', borderRadius: 8, margin: '16px 24px 0',
          fontWeight: 800, fontSize: 13, textAlign: 'center', boxShadow: '0 4px 12px rgba(153,27,27,0.15)'
        }}>
          {logoutNotice}
        </div>
      )}

      {inactivityWarning && (
        <div style={{
          position: 'fixed', top: 76, right: 24, zIndex: 999999,
          background: '#991b1b', color: '#fff', padding: '12px 20px',
          borderRadius: 10, boxShadow: '0 10px 25px rgba(0,0,0,0.3)',
          fontWeight: 800, fontSize: 13, display: 'flex', alignItems: 'center', gap: 12
        }}>
          <span>⏱️ <strong>Inactivity Notice:</strong> Automatic logout in 30 seconds due to 5 minutes of idle time.</span>
          <button
            onClick={() => setInactivityWarning(false)}
            style={{ padding: '5px 12px', background: '#fff', color: '#991b1b', border: 'none', borderRadius: 6, fontWeight: 900, cursor: 'pointer' }}
          >
            Stay Logged In
          </button>
        </div>
      )}

      <div
        key={`${activePortal}-${isAuthed}-${location.pathname}`}
        className="portal-wrapper animate-portal"
        role="tabpanel"
        aria-labelledby={`tab-${activePortal}`}
      >
        <Routes>
          <Route path="/" element={<SchoolHome />} />
          <Route path="/admin" element={renderPortalView('admin', AdminPortal)} />
          <Route path="/accountant" element={renderPortalView('accountant', AccountantPortal)} />
          <Route path="/parent" element={renderPortalView('parent', ParentPortal)} />
          <Route path="/teacher" element={renderPortalView('teacher', TeacherPortal)} />
          <Route path="/student" element={renderPortalView('student', StudentPortal)} />
          <Route path="*" element={<Navigate to="/admin" replace />} />
        </Routes>
      </div>
    </div>
    </PortalDataProvider>
  );
}

export default function App() {
  return (
      <HashRouter>
        <AppRoutes />
      </HashRouter>
  );
}

