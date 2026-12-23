import test from 'node:test';
import assert from 'node:assert/strict';
import { setUp, call, makeLead } from './harness.js';
import { phoneKey, emailKey, onePerPerson, newestSubmissions } from '../base44/shared/samePerson.ts';

const user = { email: 'agent@example.com', role: 'user' };
const admin = { email: 'admin@example.com', role: 'admin' };
const orderOf = (leads, extra = {}) => ({
  id: 'order-1', customer_id: 'c1', customer_email: user.email, status: 'completed',
  leads_purchased: leads.map((l) => l.id), lead_data_snapshot: leads, ...extra
});
const inCart = (lead) => ({ id: `cart-${lead.id}`, lead_id: lead.id, external_id: lead.external_id, lead_type: 'life', state: lead.state });
const ids = (leads) => leads.map((l) => l.id).sort();
// The same person sending the form again, typed a little differently.
const resubmit = (lead, daysOld, fields = {}) => makeLead(daysOld, {
  last_name: lead.last_name, email: lead.email.toUpperCase(), phone: `+1${lead.phone.replace(/\D/g, '')}`, ...fields
});

test('phone numbers match whatever the punctuation or country code', () => {
  const same = ['(303) 555-0101', '1(303) 555-0101', '+13035550101', '303.555.0101'].map(phoneKey);
  assert.equal(new Set(same).size, 1);
});

test('unusable phones and emails never match anyone', () => {
  for (const phone of [null, undefined, '', '#ERROR!', '555-0101', '0000000000', '+1 111 111 1111']) assert.equal(phoneKey(phone), null);
  assert.equal(emailKey('', 'Smith'), null);
  assert.equal(emailKey('none', 'Smith'), null);
  assert.equal(emailKey('a@example.com', ''), null);
  const blanks = [makeLead(5, { phone: null, email: null }), makeLead(5, { phone: '', email: '' })];
  assert.equal(onePerPerson(blanks).kept.length, 2);
});

test('a shared email needs the same last name; a shared phone does not', () => {
  const [a, b] = [makeLead(5), makeLead(6)];
  assert.equal(onePerPerson([a, { ...b, email: a.email }]).kept.length, 2);
  assert.equal(onePerPerson([a, { ...b, email: a.email, last_name: a.last_name.toUpperCase() }]).kept.length, 1);
  assert.equal(onePerPerson([a, { ...b, phone: a.phone }]).kept.length, 1);
});

test('the newest submission is kept, also when rows are only linked through a third', () => {
  const newest = makeLead(10);
  const middle = makeLead(20, { phone: newest.phone });
  const oldest = makeLead(30, { email: middle.email, last_name: middle.last_name });
  const { kept, repeats } = onePerPerson([oldest, newest, middle]);
  assert.deepEqual(kept, [newest]);
  assert.deepEqual(repeats, [oldest, middle]);
});

test('stock keeps one lead per person within each lead type', () => {
  const life = makeLead(100);
  const olderLife = resubmit(life, 130, { lead_type: 'life' });
  const home = resubmit(life, 120, { lead_type: 'Home' });
  assert.deepEqual(newestSubmissions([olderLife, life, home]), [life, home]);
});

test('browse shows someone who sent the form three times once, as the newest', async () => {
  const newest = makeLead(100);
  const other = makeLead(100);
  setUp({ leads: [resubmit(newest, 140), newest, resubmit(newest, 200), other] });
  const { leads } = await call('getFilteredLeads', { filters: {} });
  assert.deepEqual(ids(leads), ids([newest, other]));
});

test('an older submission does not come back when the newest is sold in its tier', async () => {
  const newest = makeLead(2, { tier_1_sold: true });
  setUp({ leads: [newest, resubmit(newest, 100)] });
  assert.equal((await call('getFilteredLeads', { filters: {} })).total, 0);
});

test('browse hides people the signed-in customer already has, and still shows them to others', async () => {
  const bought = makeLead(200);
  const again = resubmit(bought, 100, { lead_type: 'Home' });
  const orders = [orderOf([bought])];
  setUp({ leads: [again], orders, user });
  assert.equal((await call('getFilteredLeads', { filters: {} })).total, 0);
  setUp({ leads: [again], orders, user: { email: 'someone.else@example.com' } });
  assert.equal((await call('getFilteredLeads', { filters: {} })).total, 1);
});

test('browse never returns contact details', async () => {
  setUp({ leads: [makeLead(100)] });
  const [lead] = (await call('getFilteredLeads', { filters: {} })).leads;
  assert.equal(lead.phone, null);
  assert.equal(lead.email, null);
  assert.equal(lead.last_name, undefined);
});

test('the cart check names repeats and people already bought', async () => {
  const bought = makeLead(200);
  const again = resubmit(bought, 100);
  const twice = makeLead(100);
  const older = resubmit(twice, 150);
  const fine = makeLead(100);
  setUp({ leads: [again, twice, older, fine], orders: [orderOf([bought])], user });
  const result = await call('checkLeadAvailability', { lead_ids: ids([again, older, twice, fine]) });
  assert.deepEqual(result.available.sort(), ids([twice, fine]));
  assert.deepEqual(Object.fromEntries(result.unavailable.map((u) => [u.lead_id, u.reason])),
    { [again.id]: 'already_yours', [older.id]: 'same_person' });
});

test('a guest cannot learn what a customer bought', async () => {
  const bought = makeLead(200);
  const again = resubmit(bought, 100);
  setUp({ leads: [again], orders: [orderOf([bought])] });
  const result = await call('checkLeadAvailability', { lead_ids: [again.id], user_email: user.email });
  assert.deepEqual(result.available, [again.id]);
});

test('checkout charges for one lead per person and none the customer has', async () => {
  const bought = makeLead(200);
  const again = resubmit(bought, 100);
  const twice = makeLead(100);
  const older = resubmit(twice, 100 + 30);
  const fine = makeLead(100);
  const { entities, sessions } = setUp({ leads: [again, twice, older, fine], orders: [orderOf([bought])], user });
  const result = await call('createCheckoutSession', { cartItems: [again, older, twice, fine].map(inCart) });
  assert.equal(result.httpStatus, 200);
  assert.equal(result.subtotal, 7); // two Life leads at $3.50
  const leadLines = sessions[0].line_items.filter((line) => !/Fee/.test(line.price_data.product_data.name));
  assert.equal(leadLines.reduce((sum, line) => sum + line.quantity, 0), 2);
  const pending = entities.Order.records.find((o) => o.status === 'pending');
  assert.deepEqual([...pending.leads_purchased].sort(), ids([twice, fine]));
  assert.equal(pending.lead_data_snapshot[0].item, undefined);
  assert.equal(pending.lead_data_snapshot[0].phone, undefined);
});

test('checkout with nothing but repeats is refused before any payment', async () => {
  const bought = makeLead(200);
  const again = resubmit(bought, 100);
  const { sessions } = setUp({ leads: [again], orders: [orderOf([bought])], user });
  const result = await call('createCheckoutSession', { cartItems: [inCart(again)] });
  assert.equal(result.httpStatus, 400);
  assert.match(result.error, /already have/);
  assert.equal(sessions.length, 0);
});

test('checkout of an ordinary cart is unchanged', async () => {
  const leads = [makeLead(100), makeLead(100), makeLead(200)];
  const { sessions } = setUp({ leads, user });
  const result = await call('createCheckoutSession', { cartItems: leads.map(inCart) });
  assert.equal(result.subtotal, 8.75);
  assert.equal(sessions.length, 1);
});

// The five admin tools that put leads on an order: each is offered a person the customer
// already has and one person twice, and may only use the good ones.
const swapOut = { state: 'WY', lead_type: 'Life' };
const adminTools = {
  addLeadsToOrder: () => ({ count: 2, age_min: 1, age_max: 400, dry_run: false }),
  replaceLeadsInOrder: (order) => ({ targets: order.lead_data_snapshot.slice(1).map((l) => ({ external_id: l.external_id })), dry_run: false }),
  replaceCrossOrderDuplicates: (order) => ({
    duplicate_leads: order.lead_data_snapshot.slice(1).map((l) => ({ lead_id: l.id, state: 'WY' })), dry_run: false
  }),
  replaceOutOfStateLeads: () => ({ allowed_states: ['WY'] }),
  replaceOrderWithRecruiting: () => ({ needed_count: 2, dry_run: false })
};
for (const [name, payload] of Object.entries(adminTools)) {
  test(`${name} never picks a repeat`, async () => {
    const type = name === 'replaceOrderWithRecruiting' ? 'Recruiting' : 'Life';
    const home = name === 'replaceOutOfStateLeads' ? 'CO' : 'WY';
    const had = makeLead(200, { ...swapOut, lead_type: type });
    const current = [had, makeLead(100, { ...swapOut, state: home, lead_type: type }), makeLead(100, { ...swapOut, state: home, lead_type: type })];
    const again = resubmit(had, 100, { ...swapOut, lead_type: type });
    const twice = makeLead(100, { ...swapOut, lead_type: type });
    const older = resubmit(twice, 101, { ...swapOut, lead_type: type });
    const fine = makeLead(102, { ...swapOut, lead_type: type });
    const order = orderOf(current.map((l) => ({ ...l, lead_id: l.id })));
    setUp({ leads: [again, older, twice, fine], orders: [order], user: admin });
    const result = await call(name, { order_id: order.id, ...payload(order) });
    assert.equal(result.success, true, JSON.stringify(result));
    const added = order.leads_purchased.filter((id) => !current.some((l) => l.id === id));
    assert.equal(added.length, 2);
    assert.ok(!added.includes(again.id), 'gave a person the customer already has');
    assert.ok(!(added.includes(twice.id) && added.includes(older.id)), 'gave the same person twice');
  });
}
