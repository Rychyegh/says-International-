const normalized = value => String(value || '').trim().toLowerCase();

export function billCatalogueClass(snapshot, student, requestedClass) {
  const level = String(student.level || student.classLevel || requestedClass || '').trim();
  if (!level) throw new Error('Choose a class before posting.');
  const section = student.classSection || student.class_section || student.subClass || student.section || student.stream;
  const base = level.replace(/(\d)\s*[a-z]$/i, '$1');
  let specific = level;
  if (section) specific = /^[a-z]$/i.test(section) ? base + section : section;
  if (normalized(specific).replace(/(\d)\s*[a-z]$/, '$1') !== normalized(base) ||
      (base!==level && normalized(specific)!==normalized(level))) throw new Error('Check the learner’s class and section.');

  const keys = Object.keys(snapshot.feeSchedule);
  const key = [specific, level, base].filter(Boolean).map(name =>
    keys.find(k => normalized(k) === normalized(name))).find(Boolean);
  const period = snapshot.academicYear + ' ' + snapshot.academicTerm;
  if (!key) throw new Error('Save the fee catalogue for ' + level + ' in Rates & Schedule for ' + period + ' before posting.');
  return key;
}

export function resolveBillCatalogue(snapshot, student, requestedClass, items, individual = false) {
  const key = billCatalogueClass(snapshot, student, requestedClass);
  const period = snapshot.academicYear + ' ' + snapshot.academicTerm;
  const catalog = snapshot.feeSchedule[key].baseBill;
  const used = new Set();
  if (individual && (!items.length || items.some(item => !item.serviceId))) throw new Error('Select at least one saved compulsory fee.');
  if (!individual && items.length !== catalog.length) throw new Error('Review all compulsory items in Rates & Schedule.');
  const lines = items.map(item => {
    const matches = catalog.filter(row => item.serviceId ? row.id === item.serviceId :
      normalized(row.details) === normalized(item.details));
    const row = matches[0];
    if (matches.length !== 1 || used.has(row) || normalized(row.details) !== normalized(item.details)) {
      throw new Error('Check ' + item.details + ' in Rates & Schedule. Load the saved fees for ' + key + ' ' + period + ' and resolve missing or duplicate items.');
    }
    if (Number(row.amount) !== item.amount) {
      throw new Error('Rates changed for ' + key + ' ' + period + '. Load and review the saved rates before posting.');
    }
    used.add(row);
    return { ...item, details:row.details, serviceId:row.id, account_id:row.account_id || row.accountId,
      account_code:row.account_code || row.accountCode, account_name:row.account_name || row.accountName || row.billAccount };
  });
  return { key, lines };
}
