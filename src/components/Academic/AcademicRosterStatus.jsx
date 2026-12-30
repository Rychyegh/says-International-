import React from 'react';

export default function AcademicRosterStatus({roster, picker = false, onRefresh}) {
  if (!roster) return null;
  const {level, levels, status, students, retry, selectLevel} = roster;
  return <div className="academic-roster-status">
    {picker && <select aria-label="Class" value={level} onChange={e=>selectLevel(e.target.value)}>
      <option value="">Select class</option>
      {levels.map(name=><option key={name}>{name}</option>)}
    </select>}
    <span role="status">{!level ? 'Select a class to load students.' :
      status === 'loading' ? 'Loading students for ' + level + '…' :
      status === 'error' ? 'Could not load students for ' + level + '.' :
      level + ' · ' + students.length + (students.length === 1 ? ' student' : ' students')}</span>
    {level && status !== 'loading' && <button type="button" onClick={()=>{onRefresh?.(); retry();}}>
      {status === 'error' ? 'Retry' : 'Refresh class'}
    </button>}
  </div>;
}
