import { billCatalogueClass } from './billCatalogue.js';

const nameKey = value => String(value || '').replace(/^\s*optional:\s*/i, '').trim().replace(/\s+/g, ' ').toLowerCase();

export function billFeeChoices(snapshot, bill, optional, items) {
  if (!snapshot.version || snapshot.academicYear !== bill.academicYear || snapshot.academicTerm !== bill.term)
    throw new Error('No saved rates for this billing period. Check Rates & Schedule.');
  const key = billCatalogueClass(snapshot, bill);
  const schedule = snapshot.feeSchedule[key];
  const used = new Set(items.map(item => nameKey(item.details)));
  const choices = [];
  for (const row of optional ? schedule.optionalBills : schedule.baseBill) {
    const details = String(row.details || row.label || row.name || '').trim();
    const name = nameKey(details);
    const amount = Number(row.amount);
    if (!name || used.has(name) || row.amount == null || !String(row.amount).trim() || !Number.isFinite(amount) || amount < 0) continue;
    used.add(name);
    // Template IDs are not invoice line IDs. The revision API resolves the posting account.
    const identity = row.catalog_item_id || row.id || row.service_id;
    choices.push({ details, amount, is_optional: optional,
      ...(identity ? {catalog_item_id: String(identity)} : {}) });
  }
  return choices;
}
