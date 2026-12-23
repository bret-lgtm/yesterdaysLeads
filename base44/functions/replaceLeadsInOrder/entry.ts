import { createClientFromRequest } from 'npm:@base44/sdk@0.8.31';
import { getTierNumFromAge } from '../../shared/tierSuppression.ts';
import { peopleCustomerHas, isKnownPerson, personKeys } from '../../shared/samePerson.ts';

// Replaces specific leads inside an existing order with fresh inventory of the
// same lead type and the same state, keeping the order's totals untouched.
// Usage: { order_id, targets: [{ external_id } | { lead_id }], dry_run }
//   targets   - the leads to swap out (external_id preferred)
//   dry_run   - true (default) only reports what would happen

const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
const SUPABASE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

function ageFromExternalId(externalId) {
  if (!externalId) return 0;
  const dateStr = String(externalId).split('-')[0];
  if (dateStr.length !== 8) return 0;
  const uploadDate = new Date(
    parseInt(dateStr.substring(0, 4)),
    parseInt(dateStr.substring(4, 6)) - 1,
    parseInt(dateStr.substring(6, 8))
  );
  if (isNaN(uploadDate.getTime())) return 0;
  return Math.max(0, Math.floor((Date.now() - uploadDate) / (1000 * 60 * 60 * 24)));
}

function formatLead(lead) {
  const { custom_data, created_at, ...coreFields } = lead;
  const cleaned = {};
  for (const [key, value] of Object.entries(coreFields)) {
    if (!/^tier_\d+_sold$/.test(key)) cleaned[key] = value;
  }
  return { ...cleaned, age_in_days: ageFromExternalId(lead.external_id), ...(custom_data || {}) };
}

async function fetchCandidates(leadType, state) {
  const params = new URLSearchParams();
  params.append('select', '*');
  params.append('lead_type', `ilike.${leadType}`);
  params.append('state', `eq.${state}`);
  params.append('limit', '2000');
  const res = await fetch(`${SUPABASE_URL}/rest/v1/aged_leads?${params.toString()}`, {
    headers: {
      'apikey': SUPABASE_KEY,
      'Authorization': `Bearer ${SUPABASE_KEY}`,
      'Content-Type': 'application/json'
    }
  });
  if (!res.ok) throw new Error(`Supabase error: ${res.status} ${await res.text()}`);
  return await res.json();
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (user?.role !== 'admin') return Response.json({ error: 'Forbidden' }, { status: 403 });

    const { order_id, targets = [], dry_run = true } = await req.json();
    if (!order_id || !targets.length) {
      return Response.json({ error: 'order_id and targets required' }, { status: 400 });
    }

    const order = await base44.asServiceRole.entities.Order.get(order_id).catch(() => null);
    if (!order) return Response.json({ error: 'Order not found' }, { status: 404 });

    const snapshot = order.lead_data_snapshot || [];
    const purchased = order.leads_purchased || [];

    // Resolve every target inside the order snapshot.
    const targetIndexes = [];
    for (const target of targets) {
      const idx = snapshot.findIndex((l) =>
        (target.lead_id && (l.lead_id === target.lead_id || l.id === target.lead_id)) ||
        (target.external_id && l.external_id === target.external_id)
      );
      if (idx === -1) {
        return Response.json({ error: `Lead not found in order: ${target.external_id || target.lead_id}` }, { status: 400 });
      }
      if (targetIndexes.includes(idx)) {
        return Response.json({ error: `Duplicate target: ${target.external_id || target.lead_id}` }, { status: 400 });
      }
      targetIndexes.push(idx);
    }

    const removed = targetIndexes.map((i) => snapshot[i]);
    const alreadyOwned = new Set(purchased);
    for (const lead of snapshot) {
      if (lead.lead_id) alreadyOwned.add(lead.lead_id);
      if (lead.id) alreadyOwned.add(lead.id);
    }

    // People this customer already has; each replacement picked below joins them.
    const customerPeople = await peopleCustomerHas(base44.asServiceRole.entities, order.customer_email);
    for (const lead of snapshot) for (const key of personKeys(lead)) customerPeople.add(key);

    // Candidate pool per lead type + state.
    const pools = {};
    for (const lead of removed) {
      const key = `${String(lead.lead_type).toLowerCase()}|${String(lead.state || '').toUpperCase()}`;
      if (pools[key]) continue;
      const rows = await fetchCandidates(lead.lead_type, String(lead.state || '').toUpperCase());
      pools[key] = rows
        .map((row) => ({ row, age: ageFromExternalId(row.external_id) }))
        .map(({ row, age }) => ({
          row,
          age,
          tier: getTierNumFromAge(age),
          available: !row[`tier_${getTierNumFromAge(age)}_sold`] && !alreadyOwned.has(row.id) && !isKnownPerson(row, customerPeople)
        }))
        .filter((c) => c.available);
    }

    // Verify a shortlist against recorded sales so nothing already sold is reused.
    const shortlist = [];
    for (const lead of removed) {
      const key = `${String(lead.lead_type).toLowerCase()}|${String(lead.state || '').toUpperCase()}`;
      const targetAge = ageFromExternalId(lead.external_id);
      const targetTier = getTierNumFromAge(targetAge);
      const sorted = [...pools[key]].sort((a, b) => {
        const tierA = a.tier === targetTier ? 0 : 1;
        const tierB = b.tier === targetTier ? 0 : 1;
        if (tierA !== tierB) return tierA - tierB;
        return Math.abs(a.age - targetAge) - Math.abs(b.age - targetAge);
      });
      shortlist.push(...sorted.slice(0, 30).map((c) => c.row.id));
    }

    const sold = new Set();
    const uniqueShortlist = [...new Set(shortlist)];
    for (let i = 0; i < uniqueShortlist.length; i += 50) {
      const batch = uniqueShortlist.slice(i, i + 50);
      const records = await base44.asServiceRole.entities.LeadSuppression.filter({ lead_id: { $in: batch } });
      records.forEach((r) => sold.add(r.lead_id));
    }

    // Pick one replacement per target.
    const used = new Set();
    const replacements = [];
    const errors = [];
    for (let i = 0; i < removed.length; i++) {
      const lead = removed[i];
      const key = `${String(lead.lead_type).toLowerCase()}|${String(lead.state || '').toUpperCase()}`;
      const targetAge = ageFromExternalId(lead.external_id);
      const targetTier = getTierNumFromAge(targetAge);
      const pool = pools[key]
        .filter((c) => !used.has(c.row.id) && !sold.has(c.row.id) && !isKnownPerson(c.row, customerPeople))
        .sort((a, b) => {
          const tierA = a.tier === targetTier ? 0 : 1;
          const tierB = b.tier === targetTier ? 0 : 1;
          if (tierA !== tierB) return tierA - tierB;
          return Math.abs(a.age - targetAge) - Math.abs(b.age - targetAge);
        });
      if (!pool.length) {
        errors.push(`No ${lead.lead_type} inventory left in ${lead.state} for ${lead.first_name} ${lead.last_name}`);
        continue;
      }
      used.add(pool[0].row.id);
      for (const key of personKeys(pool[0].row)) customerPeople.add(key);
      replacements.push({ index: targetIndexes[i], removed: lead, chosen: pool[0] });
    }

    if (errors.length) {
      return Response.json({ error: errors.join('; ') }, { status: 400 });
    }

    const preview = replacements.map((r) => ({
      removed: {
        external_id: r.removed.external_id,
        name: `${r.removed.first_name} ${r.removed.last_name}`,
        state: r.removed.state,
        lead_type: r.removed.lead_type,
        age_in_days: ageFromExternalId(r.removed.external_id)
      },
      added: {
        id: r.chosen.row.id,
        external_id: r.chosen.row.external_id,
        name: `${r.chosen.row.first_name} ${r.chosen.row.last_name}`,
        city: r.chosen.row.city,
        state: r.chosen.row.state,
        lead_type: r.chosen.row.lead_type,
        age_in_days: r.chosen.age,
        tier: `tier${r.chosen.tier}`
      }
    }));

    if (dry_run) {
      return Response.json({ dry_run: true, order_id, replacing: preview });
    }

    // Resolve the removed leads' UUIDs so leads_purchased stays aligned.
    const removedExternalIds = removed.map((l) => l.external_id).filter(Boolean);
    const removedUuidByExternal = {};
    if (removedExternalIds.length) {
      const list = removedExternalIds.map((id) => `"${id}"`).join(',');
      const res = await fetch(`${SUPABASE_URL}/rest/v1/aged_leads?external_id=in.(${list})&select=id,external_id`, {
        headers: { 'apikey': SUPABASE_KEY, 'Authorization': `Bearer ${SUPABASE_KEY}` }
      });
      if (res.ok) {
        for (const row of await res.json()) removedUuidByExternal[row.external_id] = row.id;
      }
    }

    // Apply: swap snapshot entries in place so CSV row order stays stable.
    const newSnapshot = [...snapshot];
    const newPurchased = [...purchased];
    for (const r of replacements) {
      const formatted = formatLead(r.chosen.row);
      newSnapshot[r.index] = { ...formatted, lead_id: r.chosen.row.id };

      const oldIds = [
        r.removed.lead_id,
        r.removed.id,
        removedUuidByExternal[r.removed.external_id]
      ].filter(Boolean);
      const position = newPurchased.findIndex((id) => oldIds.includes(id));
      if (position >= 0) newPurchased[position] = r.chosen.row.id;
      else if (!newPurchased.includes(r.chosen.row.id)) newPurchased.push(r.chosen.row.id);
      newPurchased.splice(0, newPurchased.length, ...[...new Set(newPurchased)]);
    }

    await base44.asServiceRole.entities.Order.update(order_id, {
      leads_purchased: newPurchased,
      lead_data_snapshot: newSnapshot,
      lead_count: newPurchased.length
    });

    const internalToken = Deno.env.get('INTERNAL_FUNCTION_TOKEN');

    // Replaced-out leads stay suppressed on purpose: they were rejected as unusable,
    // so they must not be sold again.
    for (const r of replacements) {
      const tier = `tier${r.chosen.tier}`;
      await base44.asServiceRole.entities.LeadSuppression.create({
        lead_id: r.chosen.row.id,
        tier,
        order_id,
        sale_date: new Date().toISOString()
      });

      try {
        await base44.asServiceRole.functions.invoke('updateSupabaseTierStatus', {
          lead_id: r.chosen.row.id,
          tier,
          internal_token: internalToken
        });
      } catch (err) {
        console.error(`[replaceLeadsInOrder] tier flag update failed for ${r.chosen.row.id}:`, err.message);
      }
    }

    // Keep the customer's suppression list in sync so replacements never show up for sale to them.
    if (order.customer_id) {
      const customer = await base44.asServiceRole.entities.Customer.get(order.customer_id).catch(() => null);
      if (customer) {
        const merged = [...new Set([...(customer.suppression_list || []), ...replacements.map((r) => r.chosen.row.id)])];
        await base44.asServiceRole.entities.Customer.update(customer.id, { suppression_list: merged });
      }
    }

    console.log(`[replaceLeadsInOrder] order ${order_id}: replaced ${replacements.length} lead(s)`);
    return Response.json({
      success: true,
      order_id,
      replaced_count: replacements.length,
      lead_count: newPurchased.length,
      replacing: preview
    });
  } catch (error) {
    console.error('[replaceLeadsInOrder] error:', error);
    return Response.json({ error: error.message }, { status: 500 });
  }
});