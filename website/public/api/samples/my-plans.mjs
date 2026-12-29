import { B2C, TelkolabError } from './telkolab.mjs';

const telko = new B2C({
  address: process.env.TELKOLAB_ADDRESS,
  key: process.env.TELKOLAB_KEY,
});

async function myPlans(email) {
  try {
    const { esims, waiting } = await telko.details({ email });
    return [...esims.flatMap(esim => esim.plans), ...waiting];
  } catch (error) {
    if (error instanceof TelkolabError && error.code === 'not_found') return []; // new here
    throw error;
  }
}

// Check on your side who is signed in before you show this.
for (const plan of await myPlans('traveller@example.com')) {
  const left = plan.data_unlimited ? 'unlimited' : `${plan.data_left_mb ?? plan.data_mb} MB left`;
  console.log(plan.plan_name, '|', plan.status, '|', left);
}
