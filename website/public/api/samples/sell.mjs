import { B2C } from './telkolab.mjs';

const telko = new B2C({
  address: process.env.TELKOLAB_ADDRESS,
  key: process.env.TELKOLAB_KEY,
});

const plans = await telko.plans({ country: 'IN' });
if (!plans.length) throw new Error('Nothing on sale for this country.');

// Ask again just before the payment, so nobody pays for a plan you cannot give.
const plan = await telko.plan(plans[0].id);
if (!plan.available) throw new Error(`Not available: ${plan.unavailable_reason}`);

// Take the payment here, your own way. Save your order number before the next line.
const sold = await telko.assign({
  plan_id: plan.id,
  reference: 'ORDER-1042',
  customer: { email: 'traveller@example.com', first_name: 'Asha' },
});

console.log('Keep this id with your order:', sold.plan.id);
if (sold.esim) console.log('Turn this into a QR code:', sold.esim.install.activation_code);
else console.log('Accepted. The eSIM follows when one is free.');
