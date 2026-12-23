import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';
import { peopleInOrders, isKnownPerson, newestSubmissions } from '../../shared/samePerson.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
const SUPABASE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

const supabase = async (path, options = {}) => {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...options,
    headers: {
      'apikey': SUPABASE_KEY,
      'Authorization': `Bearer ${SUPABASE_KEY}`,
      'Content-Type': 'application/json',
      'Prefer': 'return=representation',
      ...(options.headers || {})
    }
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Supabase error: ${res.status} ${text}`);
  }
  return res.json();
};

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch((e) => (e.status === 401 ? null : Promise.reject(e)));
    const { filters = {} } = await req.json();

    // Suppression and block checks use the verified session only. A caller-supplied
    // address is never trusted: otherwise an anonymous caller could probe any
    // customer's purchase history or blocked status by passing their email.
    const viewerEmail = user?.email || null;
    console.log(`Lead browse requested by ${user ? 'signed-in user' : 'guest'}`);

    // Build Supabase query params
    const params = new URLSearchParams();

    // Select all columns
    params.append('select', '*');

    // Lead type filter — Supabase stores as title-case (e.g. "Final Expense"), 
    // app uses snake_case (e.g. "final_expense"). Use ilike for flexibility.
    if (filters.lead_type && filters.lead_type !== 'all') {
      const readable = filters.lead_type.replace(/_/g, ' ');
      params.append('lead_type', `ilike.${readable}`);
    }

    // State filter (single or multiple)
    if (filters.states && filters.states.length > 0) {
      params.append('state', `in.(${filters.states.join(',')})`);
    } else if (filters.state && filters.state !== 'all') {
      params.append('state', `eq.${filters.state}`);
    }

    // A fixed order keeps the pages below from repeating or skipping rows
    params.append('order', 'id');

    // Supabase default page size is 1000 — set a high limit
    params.append('limit', '20000');

    // Supabase enforces a 1000-row page size by default — paginate until we have all rows
    const PAGE_SIZE = 1000;
    let leads = [];
    let offset = 0;
    while (true) {
      const pageParams = new URLSearchParams(params);
      pageParams.set('limit', String(PAGE_SIZE));
      pageParams.set('offset', String(offset));
      const page = await supabase(`aged_leads?${pageParams.toString()}`);
      leads = leads.concat(page);
      if (page.length < PAGE_SIZE) break;
      offset += PAGE_SIZE;
    }
    console.log(`Fetched ${leads.length} leads from Supabase`);

    // Global tier suppression comes from the tier_N_sold flags on each inventory row, which are
    // set on every sale. Reading them costs nothing extra and never truncates — a list() of the
    // suppression table silently caps at 5,000 of its 80,000+ rows and would let sold leads show.
    // Per-customer: leads this customer already purchased (all tiers — prevents duplicate buys)
    const customerSoldLeadIds = new Set();
    // ...and every person they already have, whichever form submission it came from
    let customerPeople = new Set();

    if (viewerEmail) {
      const customers = await base44.asServiceRole.entities.Customer.filter({ email: viewerEmail });
      const customer = customers[0];
      if (customer?.is_blocked) {
        console.warn(`Blocked customer attempted to browse leads: ${viewerEmail}`);
        return Response.json({ leads: [], total: 0, blocked: true });
      }

      const customerOrders = await base44.asServiceRole.entities.Order.filter({ customer_email: viewerEmail, status: 'completed' });
      customerPeople = peopleInOrders(customerOrders);
      for (const order of customerOrders) {
        for (const lid of (order.leads_purchased || [])) {
          customerSoldLeadIds.add(lid);
        }
        for (const snap of (order.lead_data_snapshot || [])) {
          if (snap.external_id) customerSoldLeadIds.add(snap.external_id);
        }
      }
      // Also check Customer.suppression_list — keeps browse filtering in sync with checkout suppression
      if (customer?.suppression_list) {
        for (const lid of customer.suppression_list) {
          customerSoldLeadIds.add(lid);
        }
      }
    }

    // Process and filter leads. Someone who sent the form more than once is on sale once,
    // as their newest submission.
    let filtered = newestSubmissions(leads)
      .filter(lead => {
        if (isKnownPerson(lead, customerPeople)) return false;
        // Calculate age to determine current tier
        let _age = 0;
        if (lead.external_id) {
          const dateStr = lead.external_id.split('-')[0];
          if (dateStr.length === 8) {
            const year = parseInt(dateStr.substring(0, 4));
            const month = parseInt(dateStr.substring(4, 6)) - 1;
            const day = parseInt(dateStr.substring(6, 8));
            const uploadDate = new Date(year, month, day);
            if (!isNaN(uploadDate.getTime())) {
              _age = Math.floor((Date.now() - uploadDate) / (1000 * 60 * 60 * 24));
            }
          }
        }
        function _getTierNum(days) {
          if (days >= 1 && days <= 3) return 1;
          if (days >= 4 && days <= 14) return 2;
          if (days >= 15 && days <= 30) return 3;
          if (days >= 31 && days <= 90) return 4;
          if (days >= 91 && days <= 180) return 5;
          if (days >= 181 && days <= 365) return 6;
          if (days >= 366) return 7;
          return 1; // brand-new leads (0 days) belong to tier 1, matching checkout
        }
        const _tier = _getTierNum(_age);
        // A lead already sold in its current tier (1-4) cannot be sold again in that tier.
        // Tier 5+ leads can be resold unlimited times.
        if (_tier <= 4 && lead[`tier_${_tier}_sold`]) return false;
        return !customerSoldLeadIds.has(lead.id) && !customerSoldLeadIds.has(lead.external_id);
      })
      .map(lead => {
        // Calculate age_in_days from external_id (format: YYYYMMDD-...)
        let age_in_days = 0;
        if (lead.external_id) {
          const dateStr = lead.external_id.split('-')[0];
          if (dateStr.length === 8) {
            const year = parseInt(dateStr.substring(0, 4));
            const month = parseInt(dateStr.substring(4, 6)) - 1;
            const day = parseInt(dateStr.substring(6, 8));
            const uploadDate = new Date(year, month, day);
            if (!isNaN(uploadDate.getTime())) {
              age_in_days = Math.floor((Date.now() - uploadDate) / (1000 * 60 * 60 * 24));
            }
          }
        }

        // Determine tier availability — only show lead if its CURRENT age-based tier is still unsold
        // This prevents selling the same tier of a lead to a second customer
        function getTierNumFromAge(days) {
          if (days >= 1 && days <= 3) return 1;
          if (days >= 4 && days <= 14) return 2;
          if (days >= 15 && days <= 30) return 3;
          if (days >= 31 && days <= 90) return 4;
          if (days >= 91 && days <= 180) return 5;
          if (days >= 181 && days <= 365) return 6;
          if (days >= 366) return 7;
          return 1; // brand-new leads (0 days) belong to tier 1, matching checkout
        }
        const currentTier = getTierNumFromAge(age_in_days);
        // Tier 6+ leads can be sold unlimited times — skip tier-based suppression
        if (currentTier <= 4) {
          const currentTierSold = lead[`tier_${currentTier}_sold`];
          if (currentTierSold) return null;
        }

        // Obscure last name for browsing
        const last_name_initial = lead.last_name ? String(lead.last_name).charAt(0).toUpperCase() : '';

        // Lead contact details ARE the product. Browsing never returns email, phone,
        // date of birth or a postal address — signed in or not. Full contact data is
        // only released through the purchase-scoped CSV export.
        const customData = {};
        for (const [key, value] of Object.entries(lead.custom_data || {})) {
          const isContactField = /(address|street|dob|birth|ssn|email|phone|mobile)/i.test(key);
          if (!isContactField) customData[key] = value;
        }

        return {
          id: lead.id,
          external_id: lead.external_id,
          first_name: lead.first_name,
          last_name_initial,
          email: null,
          phone: null,
          date_of_birth: null,
          city: lead.city,
          state: lead.state,
          zip_code: lead.zip_code,
          lead_type: lead.lead_type?.toLowerCase().replace(/\s+/g, '_'),
          age_in_days,
          // Spread custom_data fields for UI compatibility
          ...customData,
          tier_1_sold: lead.tier_1_sold,
          tier_2_sold: lead.tier_2_sold,
          tier_3_sold: lead.tier_3_sold,
          tier_4_sold: lead.tier_4_sold,
          tier_5_sold: lead.tier_5_sold,
          tier_6_sold: lead.tier_6_sold,
          tier_7_sold: lead.tier_7_sold,
        };
      })
      .filter(Boolean);

    console.log(`After suppression filter: ${filtered.length}`);

    // Age range filter (supports multiple selections)
    const matchesAgeRange = (age, range) => {
      if (range === 'yesterday') return age >= 1 && age <= 3;
      if (range === '4-14') return age >= 4 && age <= 14;
      if (range === '15-30') return age >= 15 && age <= 30;
      if (range === '31-90') return age >= 31 && age <= 90;
      if (range === '91+') return age >= 91;
      if (range === '91-180') return age >= 91 && age <= 180;
      if (range === '181-365') return age >= 181 && age <= 365;
      if (range === '366+') return age >= 366;
      return false;
    };
    const ageRanges = filters.age_ranges && filters.age_ranges.length > 0
      ? filters.age_ranges
      : (filters.age_range && filters.age_range !== 'all' ? [filters.age_range] : []);
    if (ageRanges.length > 0) {
      filtered = filtered.filter(lead => {
        const age = lead.age_in_days || 0;
        return ageRanges.some(r => matchesAgeRange(age, r));
      });
    }

    // Zip code / distance filter
    if (filters.zip_code) {
      const normalizeZip = (zip) => String(zip).padStart(5, '0');
      const normalizedSearchZip = normalizeZip(filters.zip_code);

      if (filters.distance) {
        const distance = parseFloat(filters.distance);

        const getZipCoordinates = async (zipCode) => {
          const cached = await base44.asServiceRole.entities.ZipCode.filter({ zip_code: zipCode });
          if (cached.length > 0) return { latitude: cached[0].latitude, longitude: cached[0].longitude };
          const res = await fetch(
            `https://nominatim.openstreetmap.org/search?postalcode=${zipCode}&country=US&format=json&limit=1`,
            { headers: { 'User-Agent': 'YesterdaysLeads/1.0' } }
          );
          if (!res.ok) return null;
          const results = await res.json();
          if (!results.length) return null;
          const coords = { latitude: parseFloat(results[0].lat), longitude: parseFloat(results[0].lon) };
          base44.asServiceRole.entities.ZipCode.create({ zip_code: zipCode, ...coords, city: results[0].display_name?.split(',')[0] || '', state: '' }).catch(() => {});
          return coords;
        };

        const searchCoords = await getZipCoordinates(normalizedSearchZip);
        if (!searchCoords) {
          filtered = [];
        } else {
          const { latitude: lat1, longitude: lon1 } = searchCoords;
          const cachedZips = await base44.asServiceRole.entities.ZipCode.list('', 50000);
          const zipMap = new Map(cachedZips.map(z => [normalizeZip(z.zip_code), z]));

          const missingZips = [...new Set(filtered.map(l => normalizeZip(l.zip_code)).filter(z => !zipMap.has(z)))].slice(0, 5);
          for (const zipCode of missingZips) {
            try {
              const res = await fetch(`https://nominatim.openstreetmap.org/search?postalcode=${zipCode}&country=US&format=json&limit=1`, { headers: { 'User-Agent': 'YesterdaysLeads/1.0' } });
              if (res.ok) {
                const results = await res.json();
                if (results.length) {
                  const coords = { latitude: parseFloat(results[0].lat), longitude: parseFloat(results[0].lon) };
                  zipMap.set(zipCode, coords);
                  base44.asServiceRole.entities.ZipCode.create({ zip_code: zipCode, ...coords, city: results[0].display_name?.split(',')[0] || '', state: '' }).catch(() => {});
                }
              }
              await new Promise(r => setTimeout(r, 1100));
            } catch (e) { console.error(`Zip lookup failed for ${zipCode}:`, e.message); }
          }

          const haversine = (lat1, lon1, lat2, lon2) => {
            const R = 3959, dLat = (lat2 - lat1) * Math.PI / 180, dLon = (lon2 - lon1) * Math.PI / 180;
            const a = Math.sin(dLat/2)**2 + Math.cos(lat1*Math.PI/180)*Math.cos(lat2*Math.PI/180)*Math.sin(dLon/2)**2;
            return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
          };

          filtered = filtered.filter(lead => {
            const z = normalizeZip(lead.zip_code);
            if (z === normalizedSearchZip) return true;
            const zd = zipMap.get(z);
            if (!zd) return false;
            return haversine(lat1, lon1, zd.latitude, zd.longitude) <= distance;
          });
        }
      } else {
        filtered = filtered.filter(lead => {
          const z = normalizeZip(lead.zip_code);
          return z === normalizedSearchZip || z.startsWith(normalizedSearchZip);
        });
      }
    }

    console.log(`Returning ${filtered.length} filtered leads`);
    return Response.json({ leads: filtered, total: filtered.length });

  } catch (error) {
    console.error('Filter error:', error);
    return Response.json({ error: error.message, leads: [] }, { status: 500 });
  }
});