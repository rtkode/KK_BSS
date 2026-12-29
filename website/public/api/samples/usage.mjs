import { B2C } from './telkolab.mjs';

const telko = new B2C({
  address: process.env.TELKOLAB_ADDRESS,
  key: process.env.TELKOLAB_KEY,
});

const [plan] = await telko.assignedList({ reference: 'ORDER-1042' });
if (!plan) throw new Error('No plan with this order number.');

console.log('started_at,country,network,data_mb');
const limit = 500;
for (let offset = 0; ; offset += limit) {
  const records = await telko.cdrs(plan.id, { limit, offset });
  for (const r of records) console.log([r.started_at, r.country, JSON.stringify(r.network ?? ''), r.data_mb].join(','));
  if (records.length < limit) break;
}
