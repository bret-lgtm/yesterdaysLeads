// One person is one lead, however many forms they sent.
//
// Every form a person submits lands in aged_leads as its own row with its own id, so
// "has this customer had this lead?" cannot be answered by lead id alone: two rows for
// the same person never match. Everything that picks leads for a customer asks here.
//
// Two leads are the same person when they share either:
//   - the phone number (last ten digits, punctuation and country code ignored), or
//   - the email address AND the last name.
// Email alone is not enough: an agent's own address can sit on many different people.

export function phoneKey(phone) {
  const digits = String(phone ?? '').replace(/\D/g, '');
  if (digits.length < 10) return null;
  const last10 = digits.slice(-10);
  if (/^(\d)\1{9}$/.test(last10)) return null; // filler such as 0000000000
  return `p:${last10}`;
}

export function emailKey(email, lastName) {
  const address = String(email ?? '').trim().toLowerCase();
  const name = String(lastName ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  if (!/.@./.test(address) || !name) return null;
  return `e:${address}|${name}`;
}

export function personKeys(lead) {
  return [phoneKey(lead?.phone), emailKey(lead?.email, lead?.last_name)].filter(Boolean);
}

// Every person in a list of leads, as a set to test other leads against.
export function peopleIn(leads) {
  const people = new Set();
  for (const lead of leads || []) for (const key of personKeys(lead)) people.add(key);
  return people;
}

export function isKnownPerson(lead, people) {
  return personKeys(lead).some((key) => people.has(key));
}

// Everyone a customer has already received, of any lead type. Completed orders carry the
// delivered contact details in their snapshot, so no inventory lookup is needed.
export function peopleInOrders(orders) {
  return peopleIn((orders || []).flatMap((order) => order.lead_data_snapshot || []));
}

// external_id starts with the upload date (YYYYMMDD-...), which is what a lead's age is
// counted from, so it decides which of two submissions is the newer one.
function newestFirst(a, b) {
  const byDay = String(b.external_id || '').slice(0, 8).localeCompare(String(a.external_id || '').slice(0, 8));
  if (byDay !== 0) return byDay;
  const byTime = (Date.parse(b.created_at) || 0) - (Date.parse(a.created_at) || 0);
  if (byTime !== 0) return byTime;
  return String(b.external_id || b.id || '').localeCompare(String(a.external_id || a.id || ''));
}

// Drops leads for people already in `known`, and all but the newest lead for anyone who
// appears more than once. Kept leads stay in the order they came in.
export function onePerPerson(leads, known = new Set()) {
  const taken = new Set(known);
  const keep = new Set();
  for (const lead of [...leads].sort(newestFirst)) {
    const repeat = isKnownPerson(lead, taken);
    // A repeat still adds its keys: it can link a third row that shares only its other key.
    for (const key of personKeys(lead)) taken.add(key);
    if (!repeat) keep.add(lead);
  }
  return {
    kept: leads.filter((lead) => keep.has(lead)),
    repeats: leads.filter((lead) => !keep.has(lead))
  };
}

// For stock on sale: within each lead type, only a person's newest submission is offered.
export function newestSubmissions(leads) {
  const byType = new Map();
  for (const lead of leads) {
    const type = String(lead.lead_type || '').toLowerCase().replace(/[\s_]+/g, ' ').trim();
    if (!byType.has(type)) byType.set(type, []);
    byType.get(type).push(lead);
  }
  const keep = new Set();
  for (const group of byType.values()) for (const lead of onePerPerson(group).kept) keep.add(lead);
  return leads.filter((lead) => keep.has(lead));
}

// The same, looked up by the customer's email address.
export async function peopleCustomerHas(entities, email) {
  if (!email) return new Set();
  return peopleInOrders(await entities.Order.filter({ customer_email: email, status: 'completed' }));
}
