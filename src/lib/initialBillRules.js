// Optional services are added to a saved invoice through its revision workflow.
export function assertCompulsoryInitialBill(items = []) {
  if (items.some(item => item.is_optional === true || item.isOptional === true || item.optional === true || /^optional\s*:/i.test(item.details || item.description || item.name || ''))) {
    throw new Error('Post compulsory fees first. Add optional services later through Edit saved bills for the individual student.');
  }
}

// These are catalogue identities, never newly generated invoice-line IDs.
export function compulsoryBillBreakdown(items = []) {
  assertCompulsoryInitialBill(items);
  if (!items.length) throw new Error('A compulsory bill must include at least one saved catalogue item.');
  const seen = new Set();
  return items.map(item => {
    const identity = String(item.catalog_item_id ?? item.catalogItemId ?? item.id ?? item.service_id ?? item.serviceId ?? '').trim();
    if (!identity || identity.length > 100) throw new Error('Every compulsory item needs its saved catalogue ID. Load or save the school fee catalogue before posting.');
    if (seen.has(identity)) throw new Error('The bill contains the same catalogue item more than once. Review the compulsory items before posting.');
    seen.add(identity);
    const amount = Number(item.amount ?? item.fee);
    if (!Number.isFinite(amount) || amount < 0 || !/^\d+(?:\.\d{1,2})?$/.test(String(amount))) {
      throw new Error('Every compulsory item needs a non-negative amount with at most two decimal places.');
    }
    const details = String(item.details ?? item.description ?? item.name ?? '').trim();
    if (!details || details.length > 255) throw new Error('Every compulsory item needs a name of at most 255 characters.');
    const line = { details, amount, is_optional: false, catalog_item_id: identity };
    for (const [field, alias] of [['account_id','accountId'],['account_code','accountCode'],['account_name','accountName']]) {
      const value = String(item[field] ?? item[alias] ?? '').trim();
      if (value) line[field] = value;
    }
    return line;
  });
}
