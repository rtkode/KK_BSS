// telko.lab library for JavaScript, version 1.0.0. One file, nothing to install. Node 18 or later.
// For your server only: never put it, or the key, in a web page or an app.
// Guides: https://telkolab.com/APIs/Documentation

/** An answer that is not a success. Build on `code`. `requestId` helps us to find the call. */
export class TelkolabError extends Error {
  constructor(status, code, message, requestId, detail) {
    super(message); this.name = 'TelkolabError';
    this.status = status; this.code = code; this.requestId = requestId; this.detail = detail;
  }
}

const wait = ms => new Promise(done => setTimeout(done, ms));
const part = value => { if (value === undefined || value === null || value === '') throw new TypeError('An id is missing.'); return encodeURIComponent(value); };

class Client {
  #heads;
  /** address: from the page where you made the key. timeout in milliseconds. retries: how often to try again after a lost connection, a 429 or a 5xx. */
  constructor({ address, key, timeout = 30000, retries = 3 } = {}, path, header, before) {
    if (!address || !key) throw new TypeError('Give the address and the key.');
    const url = new URL(address);
    if (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname)) throw new TypeError('The address must start with https://');
    this.base = url.origin + path; this.timeout = timeout; this.retries = retries;
    this.#heads = { [header]: before + key, Accept: 'application/json', 'User-Agent': 'telkolab-js/1.0.0' };
  }

  /** Every call can be sent again safely: an order with the same reference is made once. */
  async call(method, path, { query, body } = {}) {
    const url = new URL(this.base + path);
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== null) url.searchParams.set(k, v);
    const options = { method, redirect: 'error', headers: body ? { ...this.#heads, 'Content-Type': 'application/json' } : this.#heads, body: body && JSON.stringify(body) };
    for (let turn = 0; ; turn++) {
      const last = turn >= this.retries;
      let answer, text;
      try { answer = await fetch(url, { ...options, signal: AbortSignal.timeout(this.timeout) }); text = await answer.text(); }
      catch (error) { if (last) throw error; await wait(500 * 2 ** turn); continue; }
      let data; try { data = JSON.parse(text); } catch { /* not from the API */ }
      if (answer.ok && data !== undefined) return data;
      const code = data?.error?.code ?? (data?.detail ? 'detail' : 'http_error');
      if (!last && (answer.status === 429 && code !== 'daily_limit_reached' || answer.status >= 500)) { await wait(1000 * (Number(answer.headers.get('retry-after')) || .5 * 2 ** turn)); continue; }
      throw new TelkolabError(answer.status, code, data?.error?.message ?? `The API answered ${answer.status}.`, answer.headers.get('x-request-id'), data?.detail);
    }
  }
}

/** The B2B API. You charge your customers yourself. Your system buys each plan from your prepaid wallet. */
export class B2B extends Client {
  constructor(options) { super(options, '/partner-api/v1', 'Authorization', 'Bearer '); }
  /** Says whether the key works and which environment it belongs to. */
  ping() { return this.call('GET', `/ping`); }
  /** The account behind the key, and what the key may do. */
  account() { return this.call('GET', `/account`); }
  /** What is left for new orders. Read it on a timer to warn yourself in time. */
  wallet() { return this.call('GET', `/wallet`); }
  /** Every plan you can buy, cheapest first. */
  plans(query) { return this.call('GET', `/plans`, { query }); }
  /** One plan and its price now. A last check before you buy. */
  plan(plan_id) { return this.call('GET', `/plans/${part(plan_id)}`); }
  /** Buys one plan for one customer and takes the price from your wallet. */
  placeOrder(body) { return this.call('POST', `/orders`, { body }); }
  /** The order as it is now. Read it until it is delivered or cancelled. */
  order(order_id) { return this.call('GET', `/orders/${part(order_id)}`); }
  /** Your orders, newest first, or the one with your own reference. */
  orders(query) { return this.call('GET', `/orders`, { query }); }
  /** Stops an order that still waits for stock. The money goes back to the wallet. */
  cancel(order_id) { return this.call('POST', `/orders/${part(order_id)}/cancel`); }
  /** The state of an eSIM, its plans and what was used. */
  esim(iccid) { return this.call('GET', `/esims/${part(iccid)}`); }
  /** Every movement of the wallet, newest first, to match with your books. */
  transactions(query) { return this.call('GET', `/wallet/transactions`, { query }); }
}

/** The B2C API. You run your own portal, take the payment and keep your subscribers’ logins. We give each one their eSIM and plan. */
export class B2C extends Client {
  constructor(options) { super(options, '/store-api/b2c/v1', 'X-Api-Key', ''); }
  /** Says whether the key works and which environment it belongs to. */
  ping() { return this.call('GET', `/ping`); }
  /** The account behind the key, and its currency. */
  account() { return this.call('GET', `/account`); }
  /** The catalogues you opened for B2C. */
  catalogues() { return this.call('GET', `/catalogues`); }
  /** The plans on sale, for one country, for one catalogue or for all. */
  plans(query) { return this.call('GET', `/plans`, { query }); }
  /** Ask this just before you take the payment, so nobody pays for a plan you cannot give. */
  plan(plan_id) { return this.call('GET', `/plans/${part(plan_id)}`); }
  /** After a successful payment, gives the subscriber the plan and answers with the eSIM. */
  assign(body) { return this.call('POST', `/assigned-plans`, { body }); }
  /** Starts the days of a plan that is ready. */
  activate(id) { return this.call('POST', `/assigned-plans/${part(id)}/activate`); }
  /** Stops a plan that still waits for stock. What it took from your wallet goes back. */
  cancel(id) { return this.call('POST', `/assigned-plans/${part(id)}/cancel`); }
  /** A subscriber with their eSIMs and plans. Ask by email, by ICCID or by id. */
  details(query) { return this.call('GET', `/details`, { query }); }
  /** One assigned plan as it is now. */
  assigned(id) { return this.call('GET', `/assigned-plans/${part(id)}`); }
  /** The plans you assigned, newest first, or the one with your own order number. */
  assignedList(query) { return this.call('GET', `/assigned-plans`, { query }); }
  /** What was used on one plan, in total and for each country. */
  usage(id, query) { return this.call('GET', `/assigned-plans/${part(id)}/usage`, { query }); }
  /** The network’s usage records of this plan only. Another plan on the same eSIM has its own. */
  cdrs(id, query) { return this.call('GET', `/assigned-plans/${part(id)}/cdrs`, { query }); }
  /** How many eSIMs you have in each state, and how many fit each catalogue. */
  inventory() { return this.call('GET', `/inventory`); }
  /** Your eSIMs by ICCID. With active, only the ones subscribers were given: in use now, or not. */
  esims(query) { return this.call('GET', `/esims`, { query }); }
  /** Its status, who has it, how to install it and its plans. */
  esim(iccid) { return this.call('GET', `/esims/${part(iccid)}`); }
  /** What is left for new plans. Read it on a timer to warn yourself in time. */
  wallet() { return this.call('GET', `/wallet`); }
  /** Every movement of the wallet on one day, in a range of days, or all of them. */
  transactions(query) { return this.call('GET', `/wallet/transactions`, { query }); }
}
