'use strict';
const router  = require('express').Router();
const Stripe  = require('stripe');
const { prisma } = require('../utils/prisma');
const { logger } = require('../utils/logger');
const { audit }  = require('../utils/audit');
const { authenticate } = require('../middleware/authMiddleware');

// Each STRIPE_PRICE_* variable may hold a price ID (price_...) or a product ID (prod_...).
// A product ID uses that product's default price. Plans are matched by price AND product, so subscribers
// on an older price of the same product still activate. A missing variable can never collide with another plan.
const PLAN_DEFS = [['solo', 'STRIPE_PRICE_SOLO', 'Solo Practitioner', 50], ['firm', 'STRIPE_PRICE_FIRM', 'Law Firm', 0], ['government', 'STRIPE_PRICE_GOVERNMENT', 'Government', 0]]; // limit 0 = unlimited
const PLAN_MAP = {};
const resolvedPrice = {};      // plan key -> the price ID sold today
let plansResolvedAt = 0;
const planFor = (price) => PLAN_MAP[price?.id] || PLAN_MAP[price?.product] || null;

// Billing is "ready" only when the key, the webhook secret and all three prices are set.
// Anything less and checkout refuses (503) instead of selling a plan the webhook cannot activate.
const MISSING = ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'STRIPE_PRICE_SOLO', 'STRIPE_PRICE_FIRM', 'STRIPE_PRICE_GOVERNMENT'].filter(k => !process.env[k]);
const billingReady = MISSING.length === 0;
if (!billingReady) logger.error('Stripe billing is NOT configured. Missing: ' + MISSING.join(', ') + '. Checkout is disabled.');
else if (/^sk_test_/.test(process.env.STRIPE_SECRET_KEY)) logger.warn('Stripe is running with a TEST key. No real payments will be taken.');
const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null;

async function ensurePlans() {
  if (plansResolvedAt && Date.now() - plansResolvedAt < 10 * 60 * 1000) return;
  for (const [key, env, name, limit] of PLAN_DEFS) {
    const v = String(process.env[env]).trim();
    const plan = { name, limit };
    if (v.startsWith('prod_')) {
      const prod = await stripe.products.retrieve(v);
      const dp = typeof prod.default_price === 'string' ? prod.default_price : prod.default_price?.id;
      if (!dp) throw Object.assign(new Error(`${env}: product ${v} has no default price. Open the product in Stripe and set one.`), { code: 'no_default_price' });
      PLAN_MAP[v] = plan; PLAN_MAP[dp] = plan; resolvedPrice[key] = dp;
    } else {
      const pr = await stripe.prices.retrieve(v);
      PLAN_MAP[pr.id] = plan; PLAN_MAP[pr.product] = plan; resolvedPrice[key] = pr.id;
    }
  }
  plansResolvedAt = Date.now();
}

// ── PUBLIC PLAN PRICES (read from Stripe, so the site always shows the prices you configured) ──
let plansCache = { at: 0, data: null };
router.get('/plans', async (_req, res) => {
  if (!billingReady) return res.status(503).json({ error: 'Billing is not configured.' });
  try {
    if (!plansCache.data || Date.now() - plansCache.at > 10 * 60 * 1000) {
      await ensurePlans();
      const data = await Promise.all(PLAN_DEFS.map(async ([key, , name]) => {
        const pr = await stripe.prices.retrieve(resolvedPrice[key]);
        return { key, priceId: pr.id, name, amount: pr.unit_amount, currency: pr.currency, interval: pr.recurring?.interval || null, active: pr.active };
      }));
      plansCache = { at: Date.now(), data };
    }
    res.set('Cache-Control', 'public, max-age=300').json({ plans: plansCache.data.filter(p => p.active) });
  } catch (err) {
    // Log which variable failed (never its value) so a wrong ID is obvious in the Render logs.
    logger.error(`Plans error: ${err.type || 'Error'} ${err.code || ''} ${err.message} (price vars: ${PLAN_DEFS.map(([, e]) => `${e}=${String(process.env[e]).slice(0, 6)}...`).join(', ')})`);
    res.status(502).json({ error: 'Could not load plans.', reason: err.code || err.type || 'unknown' });
  }
});

// Where Stripe sends people back to. Uses FRONTEND_URL when it is a full URL, otherwise this request's own address.
function siteUrl(req) {
  const env = String(process.env.FRONTEND_URL || '').trim().replace(/\/+$/, '');
  if (/^https?:\/\//.test(env)) return env;
  logger.warn('FRONTEND_URL is missing or not a full URL (needs https://). Using the request address instead.');
  return `${req.protocol}://${req.get('host')}`;
}

// ── CREATE CHECKOUT SESSION ───────────────────────────────────────
router.post('/checkout', authenticate, async (req, res) => {
  if (!billingReady) return res.status(503).json({ error: 'Payments are not available right now. Please contact support@corverxis.com.' });
  const { priceId } = req.body;
  try { await ensurePlans(); } catch (err) { logger.error('Checkout plans error: ' + err.message); return res.status(503).json({ error: 'Payments are not available right now. Please contact support@corverxis.com.' }); }
  if (!Object.values(resolvedPrice).includes(priceId)) return res.status(400).json({ error: 'Invalid plan.' });

  try {
    const user = await prisma.user.findUnique({ where: { id: req.user.id } });
    let customerId = user.stripeCustomerId;

    if (!customerId) {
      const customer = await stripe.customers.create({
        email: user.email,
        name:  user.name || undefined,
        metadata: { userId: user.id, platform: 'NexGenLegal' },
      });
      customerId = customer.id;
      await prisma.user.update({ where: { id: user.id }, data: { stripeCustomerId: customerId } });
    }

    const session = await stripe.checkout.sessions.create({
      customer:   customerId,
      mode:       'subscription',
      line_items: [{ price: priceId, quantity: 1 }],
      success_url: `${siteUrl(req)}/?payment=success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url:  `${siteUrl(req)}/?payment=cancelled`,
      client_reference_id: user.id,
      allow_promotion_codes: true,
      billing_address_collection: 'auto',
      customer_update: { address: 'auto', name: 'auto' }, // Stripe requires name:'auto' when tax_id_collection is on for an existing customer
      tax_id_collection: { enabled: true }, // GDPR/international tax compliance
      metadata: { userId: user.id, plan: PLAN_MAP[priceId].name },
    });

    await audit(user.id, 'CHECKOUT_STARTED', 'subscription', priceId, req);
    res.json({ url: session.url });
  } catch (err) {
    logger.error('Checkout error:', err);
    res.status(500).json({ error: 'Failed to create checkout session.' });
  }
});

// ── STRIPE WEBHOOK (raw body required) ────────────────────────────
router.post('/webhook', async (req, res) => {
  if (!billingReady) return res.status(503).send('Billing not configured');
  const sig = req.headers['stripe-signature'];
  let event;

  try {
    event = stripe.webhooks.constructEvent(req.body, sig, process.env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    logger.warn('Webhook signature verification failed:', err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  // Idempotency — skip already-processed events
  const existing = await prisma.stripeEvent.findUnique({ where: { id: event.id } });
  if (existing?.processed) return res.json({ received: true });

  // Log event for SOC2 audit trail
  await prisma.stripeEvent.upsert({
    where:  { id: event.id },
    create: { id: event.id, type: event.type, payload: event },
    update: {},
  });

  try {
    await ensurePlans();
    switch (event.type) {

      case 'checkout.session.completed': {
        const session   = event.data.object;
        // Server checkout sets client_reference_id to the user id. The marketing-page Payment Links
        // set it to the buyer's email, so fall back to matching on email.
        const ref       = session.client_reference_id || '';
        const email     = String(ref.includes('@') ? ref : (session.customer_details?.email || session.customer_email || '')).toLowerCase();
        const found     = ref && !ref.includes('@')
          ? await prisma.user.findUnique({ where: { id: ref } })
          : (email ? await prisma.user.findFirst({ where: { email } }) : null);
        const userId    = found?.id;
        const subId     = session.subscription;
        const sub       = await stripe.subscriptions.retrieve(subId);
        const plan      = planFor(sub.items.data[0]?.price);

        if (!userId) logger.error(`Checkout completed but no user matched (ref=${ref ? 'set' : 'none'}). Activate manually. session=${session.id}`);
        if (userId && plan) {
          await prisma.user.update({
            where: { id: userId },
            data: {
              stripeCustomerId: session.customer || undefined,
              paid: true,
              plan: plan.name,
              stripeSubscriptionId: subId,
              subscriptionStatus:   'active',
              docsLimit: plan.limit,
              subscriptionEndsAt: null,
            },
          });
          await audit(userId, 'SUBSCRIPTION_ACTIVATED', 'subscription', plan.name, null, { stripeEventId: event.id });
          logger.info(`Subscription activated: userId=${userId} plan=${plan.name}`);
        }
        break;
      }

      case 'customer.subscription.updated': {
        const sub     = event.data.object;
        const user    = await prisma.user.findFirst({ where: { stripeSubscriptionId: sub.id } });
        if (user) {
          const plan    = planFor(sub.items.data[0]?.price);
          await prisma.user.update({
            where: { id: user.id },
            data: {
              subscriptionStatus: sub.status,
              paid: sub.status === 'active',
              ...(plan && { plan: plan.name, docsLimit: plan.limit }),
            },
          });
        }
        break;
      }

      case 'customer.subscription.deleted': {
        const sub  = event.data.object;
        const user = await prisma.user.findFirst({ where: { stripeSubscriptionId: sub.id } });
        if (user) {
          await prisma.user.update({
            where: { id: user.id },
            data: {
              paid: false, plan: '',
              subscriptionStatus:   'canceled',
              stripeSubscriptionId: null,
              docsLimit: 0,
            },
          });
          await audit(user.id, 'SUBSCRIPTION_CANCELED', 'subscription', sub.id, null, { stripeEventId: event.id });
        }
        break;
      }

      case 'invoice.paid': {
        // Renewal: the plan's monthly document allowance starts again.
        const invoice = event.data.object;
        if (invoice.billing_reason === 'subscription_cycle') {
          const user = await prisma.user.findFirst({ where: { stripeCustomerId: invoice.customer } });
          if (user) await prisma.user.update({ where: { id: user.id }, data: { docsUsed: 0 } });
        }
        break;
      }

      case 'invoice.payment_failed': {
        const invoice = event.data.object;
        const user    = await prisma.user.findFirst({ where: { stripeCustomerId: invoice.customer } });
        if (user) {
          await prisma.user.update({ where: { id: user.id }, data: { subscriptionStatus: 'past_due' } });
          await audit(user.id, 'PAYMENT_FAILED', 'subscription', invoice.id, null, { stripeEventId: event.id });
        }
        break;
      }
    }

    await prisma.stripeEvent.update({ where: { id: event.id }, data: { processed: true, processedAt: new Date() } });
    res.json({ received: true });

  } catch (err) {
    logger.error('Webhook processing error:', err);
    await prisma.stripeEvent.update({ where: { id: event.id }, data: { error: err.message } });
    res.status(500).json({ error: 'Webhook processing failed.' });
  }
});

// ── GET SUBSCRIPTION STATUS ───────────────────────────────────────
router.get('/status', authenticate, async (req, res) => {
  const user = await prisma.user.findUnique({
    where: { id: req.user.id },
    select: { paid: true, plan: true, subscriptionStatus: true, docsUsed: true, docsLimit: true, subscriptionEndsAt: true },
  });
  res.json(user);
});

// ── CUSTOMER PORTAL (manage/cancel subscription) ──────────────────
router.post('/portal', authenticate, async (req, res) => {
  if (!stripe) return res.status(503).json({ error: 'Billing is not available right now.' });
  const user = await prisma.user.findUnique({ where: { id: req.user.id } });
  if (!user.stripeCustomerId) return res.status(400).json({ error: 'No subscription found.' });
  try {
    const session = await stripe.billingPortal.sessions.create({
      customer:   user.stripeCustomerId,
      return_url: siteUrl(req),
    });
    res.json({ url: session.url });
  } catch (err) {
    res.status(500).json({ error: 'Failed to open billing portal.' });
  }
});

module.exports = router;
