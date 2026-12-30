export function isSessionVerificationError(error) {
  if (error?.status !== 403) return false;
  const payload = error.payload || {};
  const code = payload.code || payload.detail?.code || '';
  return ['SESSION_VERIFICATION_REQUIRED', 'SECOND_FACTOR_REQUIRED'].includes(code)
    || /complete (?:server-side |session )?(?:pin |session )?verification|(?:pin|second.factor|session) verification (?:is )?required/i.test(String(error.message || payload.detail || ''));
}
export const academicRoleLabel = 'Head of Academics';
export const academicAdminPages = Object.freeze([
  'Dashboard', 'Academics', 'Academic Settings', 'Transcripts & Results'
]);

export function sessionRoleAllowed(portal, role) {
  if (portal === 'admin') return ['head_admin', 'sub_admin', 'academics'].includes(role);
  if (portal === 'accountant') return ['accountant', 'head_admin'].includes(role);
  if (portal === 'teacher') return ['teacher', 'subject_teacher', 'class_teacher', 'preschool_teacher', 'preschool_head'].includes(role);
  return ['student', 'parent'].includes(portal) && portal === role;
}

export function portalLink(role) {
  const portal = ['teacher', 'parent', 'student', 'accountant'].find(key =>
    role !== 'head_admin' && sessionRoleAllowed(key, role)) || 'admin';
  return 'https://www.remaljcarewell.com/#/' + portal;
}
