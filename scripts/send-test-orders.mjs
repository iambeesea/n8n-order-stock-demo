// Sends one order for each path through the "New order → stock check" workflow
// and checks the HTTP status and response. Run against fresh seed data:
//   node scripts/db-server.mjs --reset   (in one terminal)
//   node scripts/send-test-orders.mjs    (with n8n running)
const URL = process.env.ORDER_WEBHOOK ?? 'http://localhost:5678/webhook/orders';

const cases = [
  {
    name: 'In stock: reserved from the warehouse with the most free stock',
    body: { order_id: 'ORD-2001', channel: 'online', customer_email: 'Amy.Lee@Example.com', sku: 'acc-stones', qty: 6 },
    expect: 201,
    check: (r) => r.status === 'reserved' && r.warehouse === 'Nowra warehouse' && r.reorder_alert === false,
  },
  {
    name: 'In stock, but drops below the reorder point with nothing on order: reorder alert',
    body: { order_id: 'ORD-2002', channel: 'showroom', customer_email: 'sam@example.com', sku: 'HTR-WOOD-16', qty: 4 },
    expect: 201,
    check: (r) => r.status === 'reserved' && r.reorder_alert === true,
  },
  {
    name: 'Not enough stock: backorder, with the next supplier delivery in the reason',
    body: { order_id: 'ORD-2003', channel: 'phone', customer_email: 'ken@example.com', sku: 'SAU-CABIN-6', qty: 1 },
    expect: 202,
    check: (r) => r.status === 'backorder' && /next delivery/.test(r.reason),
  },
  {
    name: 'Enough in total but split across warehouses: backorder',
    body: { order_id: 'ORD-2004', channel: 'trade', customer_email: 'trade@example.com', sku: 'ACC-STONES', qty: 60 },
    expect: 202,
    check: (r) => r.status === 'backorder' && /no single warehouse/.test(r.reason),
  },
  {
    name: 'Unknown SKU: recorded and flagged for review',
    body: { order_id: 'ORD-2005', channel: 'online', customer_email: 'li@example.com', sku: 'HTR-ELEC-99', qty: 1 },
    expect: 422,
    check: (r) => r.status === 'needs_review' && /Unknown SKU/.test(r.reason),
  },
  {
    name: 'Discontinued product: flagged for review',
    body: { order_id: 'ORD-2006', channel: 'phone', customer_email: 'old@example.com', sku: 'LEGACY-STOVE', qty: 1 },
    expect: 422,
    check: (r) => r.status === 'needs_review' && /discontinued/.test(r.reason),
  },
  {
    name: 'Same order sent twice: no duplicate, original status returned',
    body: { order_id: 'ORD-2001', channel: 'online', customer_email: 'amy.lee@example.com', sku: 'ACC-STONES', qty: 6 },
    expect: 200,
    check: (r) => r.status === 'duplicate' && r.existing_status === 'reserved',
  },
  {
    name: 'Invalid payload: every problem listed',
    body: { order_id: '2007', channel: 'fax', customer_email: 'not-an-email', sku: '', qty: 0 },
    expect: 400,
    check: (r) => r.status === 'invalid' && r.errors.length === 5,
  },
  {
    name: 'Quantity too large for the database: rejected before it reaches SQL',
    body: { order_id: 'ORD-2008', channel: 'online', customer_email: 'x@example.com', sku: 'ACC-BUCKET', qty: 99999999999 },
    expect: 400,
    check: (r) => r.status === 'invalid' && r.errors.length === 1 && /1 to 1000/.test(r.errors[0]),
  },
];

let failed = 0;
for (const c of cases) {
  const res = await fetch(URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(c.body),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  const ok = res.status === c.expect && c.check(json);
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${res.status}  ${c.name}`);
  console.log('      ' + JSON.stringify(json));
}

// Two orders at the same moment for the last infrared cabin: exactly one may get it.
const send = (order_id) =>
  fetch(URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ order_id, channel: 'online', customer_email: 'rush@example.com', sku: 'CAB-IR-2', qty: 1 }),
  }).then(async (r) => ({ code: r.status, ...(await r.json()) }));
const pair = (await Promise.all([send('ORD-2009'), send('ORD-2010')])).sort((x, y) => x.code - y.code);
const pairOk =
  pair[0].code === 201 && pair[0].status === 'reserved' && pair[1].code === 202 && pair[1].status === 'backorder';
if (!pairOk) failed++;
console.log(`${pairOk ? 'PASS' : 'FAIL'}  ${pair.map((r) => r.code).join('+')}  Two orders at once for the last unit: one reserved, one backordered`);
pair.forEach((r) => console.log('      ' + JSON.stringify(r)));

const total = cases.length + 1;
console.log(failed ? `\n${failed} of ${total} cases failed` : `\nAll ${total} cases passed`);
process.exit(failed ? 1 : 0);
