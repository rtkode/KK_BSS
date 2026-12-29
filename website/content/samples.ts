// Whole jobs for /APIs/Samples. scripts/developers.mjs writes them to public/api/samples, beside the library they use. Every one has been run against Development.
export type Sample = { id: string; api: 'B2B' | 'B2C'; name: string; line: string; calls: string[]; js: string; py: string };
const js = (api: string, extra = '') => `import { ${api}${extra} } from './telkolab.mjs';

const telko = new ${api}({
  address: process.env.TELKOLAB_ADDRESS,
  key: process.env.TELKOLAB_KEY,
});
`;
const py = (api: string, extra = '', std = 'import os\n') => `${std}from telkolab import ${api}${extra}

telko = ${api}(
    address=os.environ["TELKOLAB_ADDRESS"],
    key=os.environ["TELKOLAB_KEY"],
)
`;

export const SAMPLES: Sample[] = [
  { id: 'sell', api: 'B2C', name: 'Sell a plan in your portal', line: 'Ask whether the plan can be given, take the payment, then assign it.', calls: ['plans', 'plan', 'assign'],
    js: `${js('B2C')}
const plans = await telko.plans({ country: 'IN' });
if (!plans.length) throw new Error('Nothing on sale for this country.');

// Ask again just before the payment, so nobody pays for a plan you cannot give.
const plan = await telko.plan(plans[0].id);
if (!plan.available) throw new Error(\`Not available: \${plan.unavailable_reason}\`);

// Take the payment here, your own way. Save your order number before the next line.
const sold = await telko.assign({
  plan_id: plan.id,
  reference: 'ORDER-1042',
  customer: { email: 'traveller@example.com', first_name: 'Asha' },
});

console.log('Keep this id with your order:', sold.plan.id);
if (sold.esim) console.log('Turn this into a QR code:', sold.esim.install.activation_code);
else console.log('Accepted. The eSIM follows when one is free.');
`,
    py: `${py('B2C')}
plans = telko.plans(country="IN")
if not plans:
    raise SystemExit("Nothing on sale for this country.")

# Ask again just before the payment, so nobody pays for a plan you cannot give.
plan = telko.plan(plans[0]["id"])
if not plan["available"]:
    raise SystemExit(f"Not available: {plan['unavailable_reason']}")

# Take the payment here, your own way. Save your order number before the next line.
sold = telko.assign({
    "plan_id": plan["id"],
    "reference": "ORDER-1042",
    "customer": {"email": "traveller@example.com", "first_name": "Asha"},
})

print("Keep this id with your order:", sold["plan"]["id"])
if sold["esim"]:
    print("Turn this into a QR code:", sold["esim"]["install"]["activation_code"])
else:
    print("Accepted. The eSIM follows when one is free.")
` },
  { id: 'my-plans', api: 'B2C', name: 'Show “My plans”', line: 'Everything one subscriber has, ready for a page in your portal.', calls: ['details'],
    js: `${js('B2C', ', TelkolabError')}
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
  const left = plan.data_unlimited ? 'unlimited' : \`\${plan.data_left_mb ?? plan.data_mb} MB left\`;
  console.log(plan.plan_name, '|', plan.status, '|', left);
}
`,
    py: `${py('B2C', ', TelkolabError')}

def my_plans(email):
    try:
        found = telko.details(email=email)
    except TelkolabError as error:
        if error.code == "not_found":
            return []  # new here
        raise
    return [plan for esim in found["esims"] for plan in esim["plans"]] + found["waiting"]


# Check on your side who is signed in before you show this.
for plan in my_plans("traveller@example.com"):
    left = plan["data_left_mb"] if plan["data_left_mb"] is not None else plan["data_mb"]
    print(plan["plan_name"], "|", plan["status"], "|", "unlimited" if plan["data_unlimited"] else f"{left} MB left")
` },
  { id: 'usage', api: 'B2C', name: 'Save usage as a table', line: 'All usage records of one plan, page by page, as CSV.', calls: ['assigned-list', 'cdrs'],
    js: `${js('B2C')}
const [plan] = await telko.assignedList({ reference: 'ORDER-1042' });
if (!plan) throw new Error('No plan with this order number.');

console.log('started_at,country,network,data_mb');
const limit = 500;
for (let offset = 0; ; offset += limit) {
  const records = await telko.cdrs(plan.id, { limit, offset });
  for (const r of records) console.log([r.started_at, r.country, JSON.stringify(r.network ?? ''), r.data_mb].join(','));
  if (records.length < limit) break;
}
`,
    py: `${py('B2C', '', 'import csv\nimport os\nimport sys\n\n')}
found = telko.assigned_list(reference="ORDER-1042")
if not found:
    raise SystemExit("No plan with this order number.")

table = csv.writer(sys.stdout)
table.writerow(["started_at", "country", "network", "data_mb"])
limit, offset = 500, 0
while True:
    records = telko.cdrs(found[0]["id"], limit=limit, offset=offset)
    for r in records:
        table.writerow([r["started_at"], r["country"], r["network"], r["data_mb"]])
    if len(records) < limit:
        break
    offset += limit
` },
  { id: 'order', api: 'B2B', name: 'Order, and never pay twice', line: 'One order with your own reference, then wait until the eSIM is there.', calls: ['plans', 'place-order', 'order'],
    js: `${js('B2B')}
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
`,
    py: `${py('B2B', '', 'import os\nimport time\n\n')}
plans = telko.plans(country="IN")  # cheapest first
if not plans:
    raise SystemExit("Nothing on sale for this country.")

# The same reference is the same order. After a crash, run this again: it is charged once.
order = telko.place_order({
    "plan_id": plans[0]["id"],
    "reference": "INV-1001",
    "customer": {"email": "traveller@example.com"},
})

for _ in range(12):
    if order["status"] not in ("processing", "awaiting_stock"):
        break
    time.sleep(5)
    order = telko.order(order["id"])
print(order["number"], order["status"], (order["install"] or {}).get("activation_code", "no eSIM yet"))
` },
  { id: 'wallet', api: 'B2B', name: 'Hear it before the wallet is empty', line: 'Run it every hour. It ends with an error when the balance is low, so your scheduler can warn you.', calls: ['wallet'],
    js: `${js('B2B')}
const wallet = await telko.wallet();
console.log(\`\${wallet.available} \${wallet.currency} left for new orders (\${wallet.state})\`);
if (wallet.state !== 'ok') process.exitCode = 1;
`,
    py: `${py('B2B')}
wallet = telko.wallet()
print(f"{wallet['available']} {wallet['currency']} left for new orders ({wallet['state']})")
if wallet["state"] != "ok":
    raise SystemExit(1)
` },
  { id: 'books', api: 'B2B', name: 'Match the wallet with your books', line: 'Every movement of the wallet, page by page, as CSV.', calls: ['transactions'],
    js: `${js('B2B')}
console.log('created_at,type,amount,balance_after,order_number');
const limit = 200;
for (let before; ; ) {
  const entries = await telko.transactions({ limit, before });
  for (const e of entries) console.log([e.created_at, e.type, e.amount, e.balance_after, e.order_number ?? ''].join(','));
  if (entries.length < limit) break;
  before = entries.at(-1).id;
}
`,
    py: `${py('B2B', '', 'import csv\nimport os\nimport sys\n\n')}
table = csv.writer(sys.stdout)
table.writerow(["created_at", "type", "amount", "balance_after", "order_number"])
limit, before = 200, None
while True:
    entries = telko.transactions(limit=limit, before=before)
    for e in entries:
        table.writerow([e["created_at"], e["type"], e["amount"], e["balance_after"], e["order_number"]])
    if len(entries) < limit:
        break
    before = entries[-1]["id"]
` },
];
