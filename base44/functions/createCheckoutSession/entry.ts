import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';
import Stripe from 'npm:stripe';
import { getTierNumFromAge, getSoldTierKeys } from '../../shared/tierSuppression.ts';
import { peopleInOrders, onePerPerson } from '../../shared/samePerson.ts';

Deno.serve(async (req) => {
  try {
    const stripe = new Stripe(Deno.env.get("STRIPE_SECRET_KEY"), {
      apiVersion: '2023-10-16'
    });
    console.log('Using Stripe key:', Deno.env.get("STRIPE_SECRET_KEY")?.substring(0, 7));
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch(() => null);

    const { cartItems: rawCartItems, customerEmail, couponCode, referralCode } = await req.json();

    if (!rawCartItems || rawCartItems.length === 0) {
      return Response.json({ error: 'Cart is empty' }, { status: 400 });
    }

    // Block check — reject checkout if customer is flagged as blocked
    const emailToCheck = user?.email || customerEmail;
    if (emailToCheck) {
      const customers = await base44.asServiceRole.entities.Customer.filter({ email: emailToCheck });
      if (customers[0]?.is_blocked) {
        console.warn(`Blocked customer attempted checkout: ${emailToCheck}`);
        return Response.json({ error: 'Your account has been suspended. Please contact support.' }, { status: 403 });
      }
    }

    // Deduplicate by lead_id FIRST before any pricing or Stripe line item calculations
    const seenLeadIds = new Set();
    const cartItems = rawCartItems.filter(item => {
      if (seenLeadIds.has(item.lead_id)) return false;
      seenLeadIds.add(item.lead_id);
      return true;
    });
    if (cartItems.length !== rawCartItems.length) {
      console.warn(`Deduped cart at checkout creation: ${rawCartItems.length} -> ${cartItems.length} items`);
    }

    // Suppression check: remove any leads this customer already purchased
    const emailForSuppression = user?.email || customerEmail;
    let filteredCartItems = cartItems;
    let customerPeople = new Set();
    if (emailForSuppression) {
      const existingCustomers = await base44.asServiceRole.entities.Customer.filter({ email: emailForSuppression });
      const existingCustomer = existingCustomers[0];
      const suppressionSet = new Set(existingCustomer?.suppression_list || []);

      // Also build external_id suppression set from all completed orders
      const priorOrders = await base44.asServiceRole.entities.Order.filter({ customer_email: emailForSuppression, status: 'completed' });
      customerPeople = peopleInOrders(priorOrders);
      const suppressedExternalIds = new Set();
      for (const order of priorOrders) {
        for (const snap of (order.lead_data_snapshot || [])) {
          if (snap.external_id) suppressedExternalIds.add(snap.external_id);
        }
      }

      console.log(`Suppression check for ${emailForSuppression}: ${suppressionSet.size} suppressed lead IDs, ${suppressedExternalIds.size} suppressed external IDs, cart has ${cartItems.length} items`);
      if (suppressionSet.size > 0 || suppressedExternalIds.size > 0) {
        const suppressed = cartItems.filter(item => suppressionSet.has(item.lead_id) || suppressedExternalIds.has(item.external_id));
        filteredCartItems = cartItems.filter(item => !suppressionSet.has(item.lead_id) && !suppressedExternalIds.has(item.external_id));
        if (suppressed.length > 0) {
          console.warn(`Suppression check removed ${suppressed.length} already-purchased leads for ${emailForSuppression}: ${suppressed.map(i => i.lead_id).join(', ')}`);
        }
        if (filteredCartItems.length === 0) {
          return Response.json({ error: 'All leads in your cart have already been purchased. Please browse for new leads.' }, { status: 400 });
        }
      }
    }

    // Authoritative inventory: age, lead type and state come from the live lead record,
    // never from the client's cart payload. A failed lookup stops checkout — leads are
    // never priced or charged without being verified.
    let authoritativeLeads;
    try {
      const inventoryRes = await base44.asServiceRole.functions.invoke('getSupabaseLeadsForCSV', {
        lead_ids: filteredCartItems.map(i => i.lead_id),
        internal_token: Deno.env.get('INTERNAL_FUNCTION_TOKEN')
      });
      if (!inventoryRes?.data?.success) {
        throw new Error(inventoryRes?.data?.error || 'Lead lookup failed');
      }
      authoritativeLeads = inventoryRes.data.leads || [];
    } catch (err) {
      console.error('Checkout aborted: authoritative lead lookup failed:', err.message);
      return Response.json({ error: 'We could not verify lead availability just now. Please try again.' }, { status: 503 });
    }

    const authoritativeById = new Map();
    for (const lead of authoritativeLeads) {
      if (lead.id) authoritativeById.set(lead.id, lead);
      if (lead.external_id) authoritativeById.set(lead.external_id, lead);
    }

    const normalizeLeadType = (value) => String(value || '').toLowerCase().replace(/\s+/g, '_');
    const verifiedItems = [];
    const unverifiedIds = [];
    for (const item of filteredCartItems) {
      const lead = authoritativeById.get(item.lead_id)
        || (item.external_id ? authoritativeById.get(item.external_id) : null);
      const authAge = lead ? Number(lead.age_in_days) : NaN;
      const authType = lead ? normalizeLeadType(lead.lead_type) : '';
      // Stale carts can reference leads that were sold or removed — never charge for those.
      // Age 0 is a legitimate brand-new lead (uploaded today) — it prices and suppresses as tier 1.
      if (!lead || !authType || !Number.isFinite(authAge) || authAge < 0) {
        unverifiedIds.push(item.lead_id);
        continue;
      }
      if (normalizeLeadType(item.lead_type) !== authType || String(item.state || '') !== String(lead.state || '')) {
        console.warn(`Cart metadata corrected for ${item.lead_id}: type=${item.lead_type} state=${item.state} -> type=${authType} state=${lead.state}`);
      }
      verifiedItems.push({
        ...item,
        external_id: lead.external_id || item.external_id,
        lead_type: authType,
        city: lead.city || '',
        state: lead.state || '',
        zip_code: lead.zip_code || '',
        age_in_days: Math.max(0, authAge)
      });
    }
    if (unverifiedIds.length > 0) {
      console.warn(`Removed ${unverifiedIds.length} cart item(s) that could not be verified in live inventory: ${unverifiedIds.join(', ')}`);
    }
    filteredCartItems = verifiedItems;
    if (filteredCartItems.length === 0) {
      return Response.json({ error: 'The leads in your cart are no longer available. Please browse for new leads and try again.' }, { status: 400 });
    }

    // Tier-based suppression check: remove leads whose current-age tier is already sold to someone else.
    // Only this cart's leads are looked up (in batches) so every sale record is checked — a plain
    // list() silently caps at 5,000 rows, far below the suppression table's size.
    const tierLimitedLeadIds = filteredCartItems
      .filter(item => getTierNumFromAge(item.age_in_days) <= 4)
      .map(item => item.lead_id);
    const soldTierKeys = await getSoldTierKeys(base44.asServiceRole.entities, tierLimitedLeadIds);
    const tierAlreadySold = filteredCartItems.filter(item => {
      const tierNum = getTierNumFromAge(item.age_in_days);
      if (tierNum >= 5) return false; // Tier 5+ can be sold unlimited times
      return soldTierKeys.has(`${item.lead_id}:tier${tierNum}`);
    });
    if (tierAlreadySold.length > 0) {
      console.warn(`Checkout suppression: removing ${tierAlreadySold.length} already-tier-sold leads for ${emailForSuppression}`);
      const tierSoldIds = new Set(tierAlreadySold.map(i => i.lead_id));
      filteredCartItems = filteredCartItems.filter(item => !tierSoldIds.has(item.lead_id));
      if (filteredCartItems.length === 0) {
        return Response.json({ error: 'All leads in your cart have already been sold. Please browse for new leads.' }, { status: 400 });
      }
    }

    // One person, one lead: drop anyone this customer already has, and all but the newest
    // submission of anyone in the cart twice. Done before pricing, so a repeat is never charged.
    const cartLeads = filteredCartItems.map(item => ({
      ...(authoritativeById.get(item.lead_id) || authoritativeById.get(item.external_id)),
      item
    }));
    const { kept, repeats } = onePerPerson(cartLeads, customerPeople);
    if (repeats.length > 0) {
      console.warn(`Checkout: removing ${repeats.length} lead(s) for people this customer already has or has twice in the cart`);
      filteredCartItems = kept.map(lead => lead.item);
      if (filteredCartItems.length === 0) {
        return Response.json({ error: 'You already have the people in your cart from an earlier order. Please browse for new leads.' }, { status: 400 });
      }
    }


    // === SERVER-SIDE PRICE RECALCULATION ===
    // Recalculate every cart item's price from DB PricingTier so checkout always charges
    // the current pricing-table price, regardless of what was stored in the cart at add-time.
    const allPricingTiers = await base44.asServiceRole.entities.PricingTier.list('', 100);
    const DEFAULT_PRICING = {
      final_expense: [15, 10, 7.5, 5, 2.5, 1.25, 0.75],
      premium_final_expense: [21, 14, 10, 7, 3.5, 1.75, 1],
      life: [21, 14, 10, 7, 3.5, 1.75, 1],
      veteran_life: [14, 9, 7, 5, 2, 1, 0.5],
      retirement: [29, 19, 14, 9, 4.5, 2.25, 1.25],
      home: [16, 11, 8, 5.5, 3, 1.5, 0.75],
      auto: [16, 11, 8, 5.5, 3, 1.5, 0.75],
      medicare: [15, 10, 7.5, 5, 2.5, 1.25, 0.75],
      health: [16, 11, 8, 5.5, 3, 1.5, 0.75],
      annuity: [150, 100, 75, 50, 25, 12.5, 6.25],
      recruiting: [18, 12, 9, 6, 3, 1.5, 0.75]
    };
    function getTierPriceIndex(ageInDays) {
      if (ageInDays <= 3) return 0;
      if (ageInDays <= 14) return 1;
      if (ageInDays <= 30) return 2;
      if (ageInDays <= 90) return 3;
      if (ageInDays <= 180) return 4;
      if (ageInDays <= 365) return 5;
      return 6;
    }
    let priceCorrections = 0;
    filteredCartItems = filteredCartItems.map(item => {
      const ageInDays = Math.max(1, item.age_in_days || 1);
      const customTier = allPricingTiers.find(t =>
        t.lead_type === item.lead_type &&
        ageInDays >= t.age_range_min &&
        ageInDays <= t.age_range_max
      );
      let basePrice;
      if (customTier) {
        basePrice = customTier.base_price;
      } else {
        const typePrices = DEFAULT_PRICING[item.lead_type] || DEFAULT_PRICING.auto;
        basePrice = typePrices[getTierPriceIndex(ageInDays)];
      }
      const isUnknown = String(item.state || '').toLowerCase() === 'unknown' || String(item.city || '').toLowerCase() === 'unknown';
      const correctPrice = isUnknown ? Math.round(basePrice * 0.5 * 100) / 100 : basePrice;
      if (Math.abs((item.price || 0) - correctPrice) > 0.01) {
        console.warn(`Price correction: ${item.external_id} ${item.lead_type} age=${ageInDays} state=${item.state} cart=$${item.price} -> correct=$${correctPrice}`);
        priceCorrections++;
      }
      return { ...item, price: correctPrice };
    });
    if (priceCorrections > 0) {
      console.warn(`Server-side price recalculation corrected ${priceCorrections} item(s)`);
    }

    // Group cart items by lead_type + price to create consolidated line items (Stripe has a 100 line item limit)
    const lineItemMap = {};
    for (const item of filteredCartItems) {
      const key = `${item.lead_type}__${item.price}`;
      if (!lineItemMap[key]) {
        lineItemMap[key] = {
          lead_type: item.lead_type,
          price: item.price,
          count: 0
        };
      }
      lineItemMap[key].count++;
    }

    const lineItems = Object.values(lineItemMap).map(group => ({
      price_data: {
        currency: 'usd',
        product_data: {
          name: `${group.lead_type.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())} Leads`,
          description: `$${group.price.toFixed(2)} each × ${group.count} leads`
        },
        unit_amount: Math.round(group.price * 100)
      },
      quantity: group.count
    }));

    // Get app URL for redirect — use origin only (strips path, query, trailing slash)
    const rawUrl = req.headers.get('origin') || req.headers.get('referer') || Deno.env.get('APP_URL');
    if (!rawUrl) {
      return Response.json({ error: 'Invalid app configuration' }, { status: 500 });
    }
    let appUrl;
    try {
      appUrl = new URL(rawUrl).origin;
    } catch {
      appUrl = rawUrl.split('?')[0].replace(/\/$/, '');
    }
    const successUrl = `${appUrl}/CheckoutSuccess?session_id={CHECKOUT_SESSION_ID}`;
    const cancelUrl = `${appUrl}/Checkout`;

    // Calculate subtotal first
    const subtotal = filteredCartItems.reduce((sum, item) => sum + item.price, 0);

    // Add the 3.5% processing fee as its own line item
    const PROCESSING_FEE_RATE = 0.035;
    const processingFee = Math.round(subtotal * PROCESSING_FEE_RATE * 100) / 100;
    if (processingFee > 0) {
      lineItems.push({
        price_data: {
          currency: 'usd',
          product_data: {
            name: 'Processing Fee (3.5%)',
            description: 'Payment processing fee (3.5%)'
          },
          unit_amount: Math.round(processingFee * 100)
        },
        quantity: 1
      });
      console.log(`Added processing fee line item: $${processingFee} (3.5% of $${subtotal})`);
    }

    // Validate and get discount info if coupon code provided
    let discountInfo = null;
    let promoRedemptions = 0;
    let promoMaxRedemptions = null;
    if (couponCode) {
      try {
        // Look up promotion codes by coupon code name
        const promos = await stripe.promotionCodes.list({ 
          code: couponCode,
          limit: 1,
          active: true
        });

        if (promos.data.length > 0) {
          const promo = promos.data[0];
          const coupon = promo.coupon;
          promoRedemptions = promo.times_redeemed || 0;
          promoMaxRedemptions = promo.max_redemptions || null;
          
          if (coupon.percent_off) {
            discountInfo = {
              type: 'percent',
              value: coupon.percent_off,
              amount: Math.round(subtotal * coupon.percent_off / 100 * 100) / 100
            };
          } else if (coupon.amount_off) {
            discountInfo = {
              type: 'fixed',
              value: coupon.amount_off / 100,
              amount: coupon.amount_off / 100
            };
          }
        }
      } catch (couponError) {
        console.error('Invalid coupon code:', couponCode, couponError.message);
        // Continue without coupon
      }
    }

    // Calculate final total (leads only, after discount) and grand total (leads + processing fee)
    const finalTotal = discountInfo ? Math.round((subtotal - discountInfo.amount) * 100) / 100 : subtotal;
    const grandTotal = Math.round((finalTotal + processingFee) * 100) / 100;

    // If total is free, fulfill order directly without Stripe (mirrors webhook flow)
    if (finalTotal <= 0) {
      // A fully discounted order never reaches Stripe, so no signed-in identity is
      // verified there. Require a real session before any lead data is handed over,
      // otherwise a caller could cycle through arbitrary email addresses.
      if (!user?.email) {
        return Response.json({ error: 'Please sign in to redeem this coupon code.' }, { status: 401 });
      }
      const freeEmail = user.email;
      const leadIds = filteredCartItems.map(item => item.lead_id);

      // Because the order never reaches Stripe, Stripe records no redemption against
      // the promotion code and times_redeemed stays 0 forever. Enforce the limit from
      // our own order data instead, counting every customer, so the free path cannot
      // be replayed.
      const couponKey = couponCode ? String(couponCode).toUpperCase() : null;
      if (couponKey) {
        const priorUses = await base44.asServiceRole.entities.Order.filter({ coupon_code: couponKey, status: 'completed' });
        const allowedUses = promoMaxRedemptions || 1;
        const usedBySameEmail = priorUses.some(o => (o.customer_email || '').toLowerCase() === String(freeEmail).toLowerCase());
        if (usedBySameEmail || priorUses.length >= allowedUses) {
          console.warn(`Free order blocked: coupon ${couponKey} limit reached (email=${freeEmail}, prior orders=${priorUses.length}, allowed=${allowedUses}, stripe redemptions=${promoRedemptions}/${promoMaxRedemptions})`);
          return Response.json({ error: 'This coupon code has already been used.' }, { status: 400 });
        }
      }

      // Fetch full lead data from Supabase
      let completeLeadData = [];
      try {
        const sheetsResponse = await base44.asServiceRole.functions.invoke('getSupabaseLeadsForCSV', { lead_ids: leadIds, internal_token: Deno.env.get('INTERNAL_FUNCTION_TOKEN') });
        completeLeadData = (sheetsResponse.data.leads || []).map(lead => {
          const filtered = {};
          Object.entries(lead).forEach(([key, value]) => {
            if (!['id', 'created_date', 'updated_date', 'created_by', 'created_by_id', 'is_sample'].includes(key)) {
              filtered[key] = value;
            }
          });
          return filtered;
        });
        console.log('Free order: fetched full lead data, count:', completeLeadData.length);
      } catch (err) {
        console.error('Free order: failed to fetch lead data:', err.message);
        throw new Error(`Failed to fetch lead data from sheets: ${err.message}`);
      }

      // Get or create customer record
      let customer = (await base44.asServiceRole.entities.Customer.filter({ email: freeEmail }))[0];
      if (!customer) {
        customer = await base44.asServiceRole.entities.Customer.create({
          email: freeEmail,
          full_name: freeEmail,
          suppression_list: []
        });
      }

      // Create the order
      const freeOrder = await base44.asServiceRole.entities.Order.create({
        customer_id: customer.id,
        customer_email: freeEmail,
        total_price: 0,
        lead_count: filteredCartItems.length,
        stripe_transaction_id: 'free_order',
        leads_purchased: leadIds,
        lead_data_snapshot: completeLeadData,
        coupon_code: couponKey || null,
        referred_by: referralCode || null,
        status: 'completed'
      });
      console.log('Free order created:', freeOrder.id);

      // Create suppression records
      function getTierFromAge(ageInDays) {
        if (ageInDays >= 1 && ageInDays <= 3) return 'tier1';
        if (ageInDays >= 4 && ageInDays <= 14) return 'tier2';
        if (ageInDays >= 15 && ageInDays <= 30) return 'tier3';
        if (ageInDays >= 31 && ageInDays <= 90) return 'tier4';
        if (ageInDays >= 91 && ageInDays <= 180) return 'tier5';
        if (ageInDays >= 181 && ageInDays <= 365) return 'tier6';
        if (ageInDays >= 366) return 'tier7';
        return 'tier1';
      }
      for (const item of filteredCartItems) {
        await base44.asServiceRole.entities.LeadSuppression.create({
          lead_id: item.lead_id,
          tier: getTierFromAge(item.age_in_days || 1),
          order_id: freeOrder.id,
          sale_date: new Date().toISOString()
        });
        try {
          await base44.asServiceRole.functions.invoke('updateSupabaseTierStatus', {
            lead_id: item.lead_id,
            tier: getTierFromAge(item.age_in_days || 1),
            internal_token: Deno.env.get('INTERNAL_FUNCTION_TOKEN')
          });
        } catch (err) {
          console.error(`Free order: sheet update failed for ${item.lead_id}:`, err.message);
        }
      }

      // Update Customer.suppression_list with newly purchased lead IDs
      const updatedSuppressionList = [...new Set([...(customer.suppression_list || []), ...leadIds])];
      await base44.asServiceRole.entities.Customer.update(customer.id, {
        suppression_list: updatedSuppressionList
      });
      console.log(`Free order: updated suppression_list to ${updatedSuppressionList.length} leads for ${freeEmail}`);

      // Delete cart items from database
      const cartItemsInDb = await base44.asServiceRole.entities.CartItem.filter({ user_email: freeEmail });
      for (const dbItem of cartItemsInDb) {
        try { await base44.asServiceRole.entities.CartItem.delete(dbItem.id); } catch (_) {}
      }

      return Response.json({ 
        sessionId: null,
        url: null,
        discountInfo,
        subtotal,
        processingFee: 0,
        finalTotal,
        grandTotal: 0,
        freeOrder: true,
        orderId: freeOrder.id
      });
    }

    // Check if a pending order already exists for this customer with the same leads (prevent duplicate sessions)
    const customerEmailForCheck = user?.email || customerEmail;
    if (customerEmailForCheck) {
      const existingPending = await base44.asServiceRole.entities.Order.filter({
        customer_email: customerEmailForCheck,
        status: 'pending'
      });
      const sortedNewLeads = filteredCartItems.map(i => i.lead_id).sort().join(',');
      for (const pending of existingPending) {
        const sortedExisting = (pending.leads_purchased || []).sort().join(',');
        if (sortedExisting === sortedNewLeads && pending.stripe_transaction_id !== 'pending') {
          // Try to retrieve the existing Stripe session
          try {
            const sessions = await stripe.checkout.sessions.list({ limit: 10 });
            const match = sessions.data.find(s => s.client_reference_id === pending.id && s.status === 'open');
            if (match) {
              console.log('Reusing existing checkout session:', match.id, 'for pending order:', pending.id);
              return Response.json({ sessionId: match.id, url: match.url, discountInfo, subtotal, finalTotal });
            }
          } catch (e) {
            console.warn('Could not retrieve existing session, will create new one:', e.message);
          }
        }
      }
    }

    // Create temporary order and Stripe session for paid orders
    const tempOrder = await base44.asServiceRole.entities.Order.create({
      customer_id: 'pending',
      customer_email: user?.email || customerEmail,
      total_price: subtotal,
      lead_count: filteredCartItems.length,
      stripe_transaction_id: 'pending',
      leads_purchased: filteredCartItems.map(item => item.lead_id),
      lead_data_snapshot: filteredCartItems,
      referred_by: referralCode || null,
      status: 'pending'
    });

    const checkoutConfig = {
      payment_method_types: ['card'],
      line_items: lineItems,
      mode: 'payment',
      success_url: successUrl,
      cancel_url: cancelUrl,
      customer_email: user?.email || customerEmail,
      phone_number_collection: {
        enabled: true
      },
      client_reference_id: tempOrder.id,
      metadata: {
        base44_app_id: Deno.env.get("BASE44_APP_ID"),
        user_email: user?.email || customerEmail,
        lead_count: filteredCartItems.length.toString(),
        temp_order_id: tempOrder.id
      },
      allow_promotion_codes: true
    };

    let session;
    let couponWarning = null;
    try {
      session = await stripe.checkout.sessions.create(checkoutConfig);
    } catch (stripeError) {
      // If coupon is invalid, try again without it
      if (couponCode && stripeError.type === 'StripeInvalidRequestError') {
        console.error('Coupon validation failed:', couponCode);
        delete checkoutConfig.discounts;
        session = await stripe.checkout.sessions.create(checkoutConfig);
        couponWarning = 'Coupon code was invalid and was not applied';
      } else {
        throw stripeError;
      }
    }

    // Store the session on the pending order so cancelling the order can expire the
    // session, and a paid session can always be traced back to its order.
    try {
      await base44.asServiceRole.entities.Order.update(tempOrder.id, { stripe_session_id: session.id });
    } catch (err) {
      console.warn('Could not store session id on pending order:', err.message);
    }

    return Response.json({ 
      sessionId: session.id,
      url: session.url,
      discountInfo,
      subtotal,
      processingFee,
      finalTotal,
      grandTotal,
      ...(couponWarning ? { warning: couponWarning } : {})
    });

  } catch (error) {
    console.error('Error creating checkout session:', error);
    return Response.json({ 
      error: error.message 
    }, { status: 500 });
  }
});