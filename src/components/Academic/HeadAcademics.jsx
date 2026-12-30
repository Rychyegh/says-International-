import AcademicRosterStatus from './AcademicRosterStatus';
import { reportClass } from '../../lib/terminalReportRecords';
import React, { useMemo, useState } from 'react';
import { GraduationCap, Settings, Files, LogOut, CalendarDays, Search, Plus, ChevronRight, UserRound, BookOpen, BarChart3, ArrowRight, X } from 'lucide-react';
import { academicAdminPages, academicRoleLabel } from '../../lib/sessionVerification';
import { getUserFullName, getAuthUser } from '../../services/api';
import { canApproveScore, isPublished } from '../../lib/scoreScope';
import ViewportModal from '../Modal/ViewportModal';
import './HeadAcademics.css';

const tabs = [
  [GraduationCap, 'Enter scores and prepare student reports.'],
  [Settings, 'Manage the school calendar, assessment weights and grading.'],
  [Files, 'Review submitted scores and prepare transcripts.'],
];
const reports = [
  [Files, 'Class terminal report', 'All students in a class', 'Print Class terminal report'],
  [UserRound, 'Individual terminal report', 'One student’s performance', 'Print Individual terminal report'],
  [BookOpen, 'Subject assessment', 'Scores by subject', 'Preview Subject Based Assessment Per Subject Per Term'],
  [BarChart3, 'Consolidated report', 'All subjects in one sheet', 'Consolidated Subject Based Assessment'],
];

export function AcademicHeader({ active, navigate, settings, pending, signOut, busy }) {
  const name = getUserFullName() || getAuthUser()?.name || getAuthUser()?.username || academicRoleLabel;
  return <div className="hoa">
    <header><section>
      <div className="row"><img src="/remalj-carewell-logo.jpg" alt="" />
        <div><b>REMALJ</b><small className="school">Carewell Inspirational School</small></div>
      </div>
      <nav aria-label="Academic navigation">{academicAdminPages.map((page,index) => {
        const Icon = tabs[index][0];
        return <button key={page} disabled={busy} aria-current={active===page?'page':undefined}
          className={active===page?'active':''} onClick={()=>navigate(page)}>
          <Icon size={18}/>{page}{index===2 && pending>0 && <span className="badge">{pending}</span>}
        </button>;
      })}</nav>
      <div className="row profile"><i className="avatar">{name[0].toUpperCase()}</i>
        <div><strong>{name}</strong>{name!==academicRoleLabel && <small>{academicRoleLabel}</small>}</div>
        <button title="Sign out" aria-label="Sign out" className="flat" onClick={signOut}><LogOut size={18}/></button>
      </div>
    </section></header>
    <div className="hero"><label><CalendarDays size={18}/>{[settings?.academicYear,settings?.academicTerm].filter(Boolean).join('  ·  ') || 'Academic period'}</label>
      <h1>{active}</h1><p>{tabs[academicAdminPages.indexOf(active)][1]}</p>
      <img className="art" alt="" src="/academic-books.svg"/>
    </div>
  </div>;
}

function groupSheets(rows) {
  const groups = new Map();
  for (const row of rows) {
    const status = canApproveScore(row) ? 'Pending review' : isPublished(row) ? 'Approved' : row.status === 'Declined' ? 'Returned' : 'Draft';
    const {subject, classLabel, term, year} = row;
    const key = JSON.stringify([subject,classLabel,year,term,status]);
    if (!groups.has(key)) groups.set(key,{key,subject,classLabel,term,year,status,entries:[]});
    groups.get(key).entries.push(row);
  }
  return Array.from(groups.values()).sort((a,b)=>Number(b.status==='Pending review')-Number(a.status==='Pending review'));
}

export function AcademicWork({ roster, rows, open, review, loading }) {
  const [query,setQuery] = useState('');
  const {level,selectLevel:setLevel} = roster;
  const [selected,setSelected] = useState('');
  const sheets = useMemo(()=>groupSheets(rows),[rows]);
  const current = sheets.find(s=>s.key===selected);
  const classes = [...new Set([...roster.levels,...sheets.map(s=>reportClass(s.classLabel).level).filter(Boolean)])].sort((a,b)=>a.localeCompare(b,'en',{numeric:true}));
  const pending = sheets.filter(s=>s.status==='Pending review').length;
  const filtered = sheets.filter(s=>(!level || level===reportClass(s.classLabel).level) &&
    [s.subject,s.classLabel,s.year,s.term].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  return <div className="hoa">
    <div className="grid">
      <article>
        <div className="row pad"><h2>Score sheets</h2>
          <button className="primary" onClick={()=>open('Score Sheet [Entry]')}><Plus size={18}/>Enter scores</button>
        </div>
        <div className="tools">
          <label><Search size={18}/><input type="search" aria-label="Search subjects or classes" placeholder="Search subjects or classes" value={query} onChange={e=>setQuery(e.target.value)}/></label>
          <select aria-label="Filter score sheets by class" value={level} onChange={e=>setLevel(e.target.value)}>
            <option value="">All classes</option>{classes.map(c=><option key={c}>{c}</option>)}
          </select>
        </div>
        <AcademicRosterStatus roster={roster}/>
        <div className="scroll"><table><thead><tr>{['Subject','Class','Students','Status','Action'].map(t=><th key={t}>{t}</th>)}</tr></thead>
          <tbody>{filtered.map(s=><tr key={s.key}>
            <td><strong>{s.subject || 'Unspecified subject'}</strong><small>{[s.year,s.term].filter(Boolean).join(' · ')}</small></td>
            <td>{s.classLabel || '—'}</td>
            <td>{new Set(s.entries.map(r=>r.studentUuid || r.studentId || r.id)).size}</td>
            <td><span className={'badge '+(s.status==='Pending review'?'s0':s.status==='Approved'?'s1':'s2')}>{s.status}</span></td>
            <td><button className="flat" onClick={()=>s.status==='Pending review'?review(s):setSelected(s.key)}>
              {s.status==='Pending review'?'Review':'Open'}<ChevronRight size={16}/>
            </button></td>
          </tr>)}</tbody>
        </table></div>
        {!filtered.length && <p className="pad" role="status">{loading?'Loading scores…':sheets.length?'No score sheets match these filters.':'No scores available. Use Enter scores to start a sheet.'}</p>}
      </article>
      <aside>
        <article className="pad"><h2>Reports</h2>
          {reports.map(([Icon,title,description,target])=><button className="link" key={target} onClick={()=>open(target)}>
            <i><Icon size={19}/></i><span>{title}<small>{description}</small></span><ChevronRight size={18}/>
          </button>)}
        </article>
        <article className="pad review"><strong>{pending} score {pending===1?'sheet':'sheets'} awaiting review</strong>
          <button className="flat" onClick={()=>review()}>{pending?'Review results':'View results'}<ArrowRight size={18}/></button>
        </article>
      </aside>
    </div>
    {current && <ViewportModal className="hoa hoa-modal" onClose={()=>setSelected('')}>
      <article className="pad"><div className="row"><h2>{current.subject} · {current.classLabel}</h2>
        <button aria-label="Close" onClick={()=>setSelected('')}><X size={18}/></button></div>
        <p>{current.year} · {current.term} · {current.status}</p>
        <div className="scroll"><table><thead><tr><th>Student</th><th>Class score</th><th>Exam score</th><th>Total</th></tr></thead>
          <tbody>{current.entries.map(r=><tr key={r.id}><td>{r.studentName || r.displayStudentId}<small>{r.declineNote}</small></td>
            <td>{r.classScoreConverted ?? r.classScore ?? '—'}</td><td>{r.examScoreConverted ?? r.examScore ?? '—'}</td><td>{r.score ?? '—'}</td></tr>)}</tbody>
        </table></div>
      </article>
    </ViewportModal>}
  </div>;
}
