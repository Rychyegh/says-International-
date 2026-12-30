export function feeTemplateSnapshot(raw) {
  const record = raw?.data || raw;
  if (!record || !Number.isInteger(record.version) || record.version < 0
    || !record.feeSchedule || typeof record.feeSchedule !== 'object' || Array.isArray(record.feeSchedule)
    || !Array.isArray(record.stationerySchedule)
    || !record.academicYear || !record.academicTerm) {
    throw new Error('The backend did not return a versioned fee-template snapshot. No drafts were replaced.');
  }
  for (const schedule of Object.values(record.feeSchedule)) {
    if (!schedule || !Array.isArray(schedule.baseBill) || !Array.isArray(schedule.optionalBills)) {
      throw new Error('The backend returned an invalid class fee template. No drafts were replaced.');
    }
  }
  return record;
}

export function catalogueIncomeAccounts(raw) {
  const data = raw?.data || raw;
  const rows = Array.isArray(data) ? data : [data?.accounts,data?.income_accounts].filter(Array.isArray).flat();
  return [...new Map(rows.filter(account => account && String(account.account_type || account.type).toLowerCase()==='income'
    && account.is_active !== false && String(account.status || 'active').toLowerCase()==='active'
    && account.id && account.code && account.name).map(account=>[String(account.id),account])).values()];
}

export function changeCatalogueAccount(schedule,className,group,index,account) {
  if (!['baseBill','optionalBills'].includes(group) || !schedule[className]?.[group]?.[index]?.id
    || !catalogueIncomeAccounts([account]).length) throw new Error('Choose a saved catalogue fee and active income account.');
  const entries = schedule[className][group].map((item,i)=> {
    if(i!==index) return item;
    const updated={...item};
    for(const key of ['accountId','account_id','accountCode','account_code','accountName','account_name','billAccount']) delete updated[key];
    return {...updated,account_id:String(account.id),account_code:account.code,account_name:account.name};
  });
  return {...schedule,[className]:{...schedule[className],[group]:entries}};
}
