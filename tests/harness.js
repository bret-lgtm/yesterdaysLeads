// Runs the real backend functions in Node against an in-memory app, so the tests cover the
// code that ships and never touch Base44, Supabase or Stripe. Needs Node 22.18 or newer.
import { registerHooks } from 'node:module';

const world = {};
globalThis.__world = world;

const stub = (code) => `data:text/javascript,${encodeURIComponent(code)}`;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('npm:@base44/sdk')) {
      return { url: stub('export const createClientFromRequest = () => globalThis.__world.client;'), shortCircuit: true };
    }
    if (specifier === 'npm:stripe') {
      return { url: stub('export default function Stripe() { return globalThis.__world.stripe; }'), shortCircuit: true };
    }
    return next(specifier, context);
  }
});

let served = null;
globalThis.Deno = {
  env: { get: (name) => (name === 'SUPABASE_URL' ? 'https://inventory.test' : `test-${name}`) },
  serve: (handler) => { served = handler; }
};
for (const level of ['log', 'warn']) console[level] = () => {};

const handlers = new Map();
async function handlerFor(name) {
  if (!handlers.has(name)) {
    served = null;
    const module = await import(new URL(`../base44/functions/${name}/entry.ts`, import.meta.url));
    handlers.set(name, served || module.default);
  }
  return handlers.get(name);
}

const matches = (record, query) => Object.entries(query || {}).every(([field, want]) =>
  want && typeof want === 'object' ? want.$in.includes(record[field]) : record[field] === want);

function entity(records) {
  return {
    records,
    filter: async (query) => records.filter((r) => matches(r, query)),
    list: async () => [...records],
    get: async (id) => records.find((r) => r.id === id),
    create: async (data) => { const row = { id: `new-${records.length + 1}`, ...data }; records.push(row); return row; },
    update: async (id, data) => Object.assign(records.find((r) => r.id === id), data),
    delete: async (id) => { records.splice(records.findIndex((r) => r.id === id), 1); }
  };
}

// The slice of the inventory REST API the functions use.
async function inventory(url) {
  const { searchParams } = new URL(url);
  let rows = [...world.leads];
  for (const [param, value] of searchParams) {
    if (param === 'lead_type') rows = rows.filter((r) => r.lead_type.toLowerCase() === value.replace('ilike.', '').toLowerCase());
    else if (value.startsWith('eq.')) rows = rows.filter((r) => r[param] === value.slice(3));
    else if (value.startsWith('in.(')) {
      const wanted = value.slice(4, -1).replace(/"/g, '').split(',');
      rows = rows.filter((r) => wanted.includes(r[param]));
    }
  }
  const offset = Number(searchParams.get('offset') || 0);
  return Response.json(rows.slice(offset, offset + Number(searchParams.get('limit') || 1000)));
}

export function setUp({ leads = [], orders = [], user = null }) {
  const entities = {
    Order: entity(orders), Customer: entity([]), CartItem: entity([]), LeadSuppression: entity([]),
    PricingTier: entity([]), ZipCode: entity([])
  };
  world.leads = leads;
  world.sessions = [];
  world.stripe = {
    checkout: { sessions: {
      list: async () => ({ data: [] }),
      create: async (config) => { world.sessions.push(config); return { id: 'cs_test', url: 'https://pay.test' }; }
    } }
  };
  const functions = { invoke: async (name, payload) => ({ data: await call(name, payload) }) };
  world.client = { auth: { me: async () => user }, entities, functions, asServiceRole: { entities, functions } };
  globalThis.fetch = (url) => inventory(url);
  return { entities, sessions: world.sessions };
}

export async function call(name, payload) {
  const handler = await handlerFor(name);
  const response = await handler(new Request('https://app.test/fn', {
    method: 'POST', headers: { origin: 'https://app.test' }, body: JSON.stringify(payload)
  }));
  return { ...(await response.json()), httpStatus: response.status };
}

let nextId = 0;
export function makeLead(daysOld, fields = {}) {
  nextId += 1;
  const n = String(nextId).padStart(4, '0');
  const day = new Date(Date.now() - daysOld * 86400000);
  const stamp = `${day.getFullYear()}${String(day.getMonth() + 1).padStart(2, '0')}${String(day.getDate()).padStart(2, '0')}`;
  return {
    id: `00000000-0000-4000-8000-00000000${n}`,
    external_id: `${stamp}-TEST-${n}`,
    created_at: day.toISOString(),
    lead_type: 'Life', first_name: 'Test', last_name: `Person${n}`,
    email: `person${n}@example.com`, phone: `(303) 555-${n}`,
    city: 'Denver', state: 'CO', zip_code: '80202',
    ...fields
  };
}
