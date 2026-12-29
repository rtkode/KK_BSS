import { B2B } from './telkolab.mjs';

const telko = new B2B({
  address: process.env.TELKOLAB_ADDRESS,
  key: process.env.TELKOLAB_KEY,
});

const [plan] = await telko.plans({ country: 'IN' }); // cheapest first
if (!plan) throw new Error('Nothing on sale for this country.');

// The same reference is the same order. After a crash, run this again: it is charged once.
let order = await telko.placeOrder({
  plan_id: plan.id,
  reference: 'INV-1001',
  customer: { email: 'traveller@example.com' },
});

for (let i = 0; i < 12 && ['processing', 'awaiting_stock'].includes(order.status); i++) {
  await new Promise(done => setTimeout(done, 5000));
  order = await telko.order(order.id);
}
console.log(order.number, order.status, order.install?.activation_code ?? 'no eSIM yet');
