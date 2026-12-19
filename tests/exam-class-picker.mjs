import assert from 'node:assert/strict';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser=await chromium.launch({headless:true, executablePath:process.env.CHROME_EXECUTABLE});
try {
 const page=await browser.newPage();
 const errors=[];
 let registered=false;
 page.on('pageerror',error=>errors.push(error.message));
 const students=['A','B'].map((section,i)=>({
   id:'11111111-1111-4111-8111-11111111111'+i,student_id_code:'DEMO-'+section,
   full_name:'Learner '+section,class_level:'Kindergarten 2',sub_class:'Kindergarten 2'+section
 }));
 await page.route('**/api/**',route=>{
   const path=new URL(route.request().url()).pathname;
   let json=[];
   if(registered && path.endsWith('/exams/registrations'))json=[{
     student_id:students[1].id,class_level:'KG 2',sub_class:'KG 2B',academic_year:'2026/2027',term:'Term 1',subjects:['Mathematics']
   }];
   if(path.endsWith('/students'))json=students;
   if(path.endsWith('/academic/settings'))json={academicYear:'2026/2027',academicTerm:'Term 1'};
   if(path.endsWith('/academic/catalog/subjects'))json=['Mathematics'];
   if(path.endsWith('/academic/teaching-assignments'))json=[{user_id:'teacher-test',class_level:'KG 2'}];
   return route.fulfill({json});
 });
 await page.goto('http://127.0.0.1:5179/tests/store-harness.html?enabled=1&view=teacher-classes');
 await page.evaluate(()=>{
   localStorage.setItem('says_teacher_active_nav','Score Sheet [Entry]');
   window.mountStore('teacher',true,'teacher-test',{teacher_designation:'class_teacher'});
 });
 const label=name=>page.getByLabel(name,{exact:true});
 await label('Class').selectOption('Kindergarten 2');
 await label('Sub class level').selectOption('Kindergarten 2B');
 const fields=['Arrival test','Class test 1','Class test 2','Class test 3','Exam score'];
 const marks=['72','0','88.5','64','91'];
 for (const [i,field] of fields.entries()) await label(field).fill(marks[i]);
 const values=()=>Promise.all(fields.map(field=>label(field).inputValue()));
 assert.deepEqual(await values(),marks);
 assert.ok(await page.getByRole('button',{name:'Submit exam for approval'}).isDisabled());
 await label('Sub class level').selectOption('Kindergarten 2A');
 assert.deepEqual(await values(),fields.map(()=>''));
 await label('Sub class level').selectOption('Kindergarten 2B');
 assert.deepEqual(await values(),marks);
 await page.getByRole('button',{name:'Open Exam Registration for Kindergarten 2B'}).click();
 assert.equal(await label('Candidate class').inputValue(),'Kindergarten 2');
 assert.equal(await label('Candidate section').inputValue(),'Kindergarten 2B');
 assert.equal(await page.getByRole('option',{name:/Learner B/}).count(),1);
 assert.equal(await page.getByRole('option',{name:/Learner A/}).count(),0);
 await page.getByRole('button',{name:'Bulk Class Exam Registration'}).click();
 assert.equal(await label('Target class level').inputValue(),'Kindergarten 2');
 assert.equal(await label('Class section').inputValue(),'Kindergarten 2B');
 await page.getByText(/Enrolled Students in Class Kindergarten 2 \(1 Students\)/).waitFor();
 await label('Class section').selectOption('All');
 await page.getByText(/Enrolled Students in Class Kindergarten 2 \(2 Students\)/).waitFor();
 registered=true;
 await page.evaluate(()=>window.testStore.refreshBackendData());
 await page.locator('.sidebar-item').filter({hasText:'Score Sheet'}).click();
 await page.getByRole('button',{name:'Use draft marks for Mathematics'}).click();
 assert.deepEqual(await values(),marks);
 assert.ok(await page.getByRole('button',{name:'Submit exam for approval'}).isEnabled());
 assert.deepEqual(errors,[]);
 console.log('PASS: assigned KG 2, section B and all sections before registration');
} finally {await browser.close();}
