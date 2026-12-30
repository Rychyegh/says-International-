import { billCatalogueClass } from './billCatalogue.js';

const nameKey = value => String(value || '').replace(/^\s*optional:\s*/i, '').trim().replace(/\s+/g, ' ').toLowerCase();

const catalogueId = item => item.catalog_item_id || item.catalogItemId || item.service_id || item.serviceId;

export function billFeeChoices(snapshot, bill, optional, items) {
  if (!snapshot.version || snapshot.academicYear !== bill.academicYear || snapshot.academicTerm !== bill.term)
    throw new Error('No saved rates for this billing period. Check Rates & Schedule.');
  const key = billCatalogueClass(snapshot, bill);
  const schedule = snapshot.feeSchedule[key];
  const rows = [...schedule.baseBill, ...schedule.optionalBills];
  const names = new Map();
  const ids = new Set();
  for (const row of rows) {
    const name = nameKey(row.details || row.label || row.name);
    names.set(name, (names.get(name) || 0) + 1);
    if (row.id == null) continue;
    if (typeof row.id !== 'string' || !row.id.trim() || row.id.trim() !== row.id || ids.has(row.id))
      throw new Error('Check for missing or duplicate fee IDs in Rates & Schedule.');
    ids.add(row.id);
  }
  const choices = [];
  for (const row of optional ? schedule.optionalBills : schedule.baseBill) {
    const details = String(row.details || row.label || row.name || '').trim();
    const name = nameKey(details);
    const amount = Number(row.amount);
    if (!name || row.amount == null || !String(row.amount).trim() || !Number.isFinite(amount) || amount < 0) continue;
    // Older rates can have no ID. Only a unique saved title is safe in that case.
    if (!row.id && names.get(name) !== 1) continue;
    if (items.some(item => row.id && catalogueId(item)
      ? row.id === catalogueId(item) : nameKey(item.details) === name)) continue;
    choices.push({ details, amount, is_optional: optional, ...(row.id && { catalog_item_id: row.id }) });
  }
  return choices;
}

// The invoice line ID identifies an existing charge. A catalogue ID selects a new fee.
export function revisionLine(item) {
  if (item.selected === false) throw new Error('Remove unselected fees before saving.');
  const line = { details: item.details, amount: Number(item.amount), is_optional: item.is_optional };
  if (item.id) line.id = item.id;
  const id = item.catalog_item_id || item.catalogItemId || (!item.id && catalogueId(item));
  if (id) line.catalog_item_id = id;
  for (const key of ['account_id', 'account_code', 'account_name'])
    if (item[key] != null) line[key] = item[key];
  return line;
}
