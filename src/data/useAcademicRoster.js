import { useEffect, useMemo, useState } from 'react';
import { readAll } from '../lib/readAll.js';
import { reportClass } from '../lib/terminalReportRecords.js';
import { request } from '../services/api';

const empty = [];
export function useAcademicRoster(scope, classes, mapRows) {
  const [selection, select] = useState(null);
  const [response, setResponse] = useState(null);
  const current = scope && selection?.scope === scope ? selection : null;
  useEffect(() => {
    setResponse(null);
    if (!current) return;
    let active = true;
    const fetchPage = (...args) => {
      if (!active) throw new Error('Class changed');
      return request(...args);
    };
    readAll(fetchPage, '/students', {class_level: current.level},
      ['students','onboardedStudents','onboarded_students','learners','roster','records','items','results'])
      .then(rows => {
        if (!active) return;
        const matches = rows.filter(row =>
          reportClass(row.level || row.class_level || row.classLevel || '').level === current.level);
        setResponse({selection: current, students: mapRows(matches)});
      })
      .catch(() => {
        if (active) setResponse({selection: current, failed: true});
      });
    return () => { active = false; };
  }, [current, mapRows]);

  return useMemo(() => {
    if (!scope) return null;
    const level = current?.level || '';
    const result = response?.selection === current ? response : null;
    return {
      level,
      levels: [...new Set([...classes,level].map(name => reportClass(name).level).filter(Boolean))],
      students: result?.students || empty,
      status: !current ? 'idle' : !result ? 'loading' : result.failed ? 'error' : 'ready',
      selectLevel(value) {
        const next = reportClass(value || '').level;
        if (next !== level) select(next ? {scope,level:next} : null);
      },
      retry() { if (current) select({...current}); },
    };
  }, [scope, current, response, classes]);
}
