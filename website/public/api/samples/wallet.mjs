import { B2B } from './telkolab.mjs';

const telko = new B2B({
  address: process.env.TELKOLAB_ADDRESS,
  key: process.env.TELKOLAB_KEY,
});

const wallet = await telko.wallet();
console.log(`${wallet.available} ${wallet.currency} left for new orders (${wallet.state})`);
if (wallet.state !== 'ok') process.exitCode = 1;
