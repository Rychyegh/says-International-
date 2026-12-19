import { CLASS_LEVELS, getMappedSubClasses } from '../data/classStructure.js';
import { reportClass } from './terminalReportRecords.js';
import { canonicalSchoolClass } from './classLabelMatch.js';

const unique = values => [...new Set(values.filter(Boolean))];
export function examClasses(assigned, students, catalog = []) {
  const labels = assigned ?? [...CLASS_LEVELS, ...catalog, ...students.map(s => s.level || s.classLevel)];
  const classes = labels.map(reportClass);
  const levels = unique(classes.map(c => c.level));
  function sections(level) {
    const matches = classes.filter(c => c.level === level);
    const explicit = matches.map(c => c.section);
    if (assigned && matches.every(c => c.section)) return unique(explicit);
    const roster = students.flatMap(student => {
      const cls = reportClass(student.level || student.classLevel);
      if (cls.level !== level) return [];
      const section = student.classSection || student.subClass || student.section || cls.section;
      return canonicalSchoolClass(/^[a-z]$/i.test(section) ? level + section : section);
    });
    return unique([...explicit, ...getMappedSubClasses(level), ...roster]);
  }
  return { levels, sections };
}
