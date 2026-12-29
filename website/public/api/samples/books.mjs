import { B2B } from './telkolab.mjs';

const telko = new B2B({
  address: process.env.TELKOLAB_ADDRESS,
  key: process.env.TELKOLAB_KEY,
});

console.log('created_at,type,amount,balance_after,order_number');
const limit = 200;
for (let before; ; ) {
  const entries = await telko.transactions({ limit, before });
  for (const e of entries) console.log([e.created_at, e.type, e.amount, e.balance_after, e.order_number ?? ''].join(','));
  if (entries.length < limit) break;
  before = entries.at(-1).id;
}
