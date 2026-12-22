// Generates the n8n workflow JSON files in ./workflows from readable definitions.
// The JSON files are what you import into n8n; this script just keeps them consistent.
import { writeFileSync, mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

const PG = { postgres: { id: 'demoPostgres0001', name: 'Demo Postgres (local)' } };
const ERROR_WORKFLOW_ID = 'orderErrorLog001';
const sql = (strings, ...v) => String.raw({ raw: strings }, ...v).replace(/^\n/, '').replace(/\n\s*$/, '');

let n = 0;
const node = (name, type, typeVersion, position, parameters, extra = {}) => ({
  id: randomUUID(),
  name,
  type,
  typeVersion,
  position,
  parameters,
  ...extra,
});
const pg = (name, position, query, replacement, extra = {}) =>
  node(
    name,
    'n8n-nodes-base.postgres',
    2.6,
    position,
    { operation: 'executeQuery', query, options: replacement ? { queryReplacement: replacement } : {} },
    { credentials: PG, ...extra },
  );
const code = (name, position, jsCode, mode = 'runOnceForEachItem') =>
  node(name, 'n8n-nodes-base.code', 2, position, { mode, jsCode });
const cond = (leftValue, operator, rightValue) => ({
  id: randomUUID(),
  leftValue,
  rightValue,
  operator,
});
const ifNode = (name, position, conditions) =>
  node(name, 'n8n-nodes-base.if', 2, position, {
    conditions: {
      options: { caseSensitive: true, leftValue: '', typeValidation: 'loose' },
      conditions,
      combinator: 'and',
    },
    options: {},
  });
const isTrue = (expr) => cond(expr, { type: 'boolean', operation: 'true', singleValue: true }, '');
const respond = (name, position, status, body) =>
  node(name, 'n8n-nodes-base.respondToWebhook', 1.1, position, {
    respondWith: 'json',
    responseBody: `={{ JSON.stringify(${body}, null, 2) }}`,
    options: { responseCode: status },
  });
const sticky = (content, position, width, height, color = 7) =>
  node(`Note ${++n}`, 'n8n-nodes-base.stickyNote', 1, position, { content, width, height, color });

const connect = (pairs) => {
  const c = {};
  for (const [from, to, output = 0] of pairs) {
    c[from] ??= { main: [] };
    while (c[from].main.length <= output) c[from].main.push([]);
    c[from].main[output].push({ node: to, type: 'main', index: 0 });
  }
  return c;
};

const workflow = (id, name, nodes, connections, settings = {}) => ({
  id,
  name,
  active: false,
  nodes,
  connections,
  settings: { executionOrder: 'v1', timezone: 'Australia/Sydney', ...settings },
  pinData: {},
  tags: [],
});

/* ------------------------------------------------------------------ */
/* 1. New order → stock check                                          */
/* ------------------------------------------------------------------ */

const validateJs = `// Clean the incoming order and list every problem, so the caller can fix them all at once.
const b = $json.body ?? {};
const order = {
  order_id: String(b.order_id ?? '').trim().toUpperCase(),
  channel: String(b.channel ?? '').trim().toLowerCase(),
  customer_email: String(b.customer_email ?? '').trim().toLowerCase(),
  sku: String(b.sku ?? '').trim().toUpperCase(),
  qty: Number(b.qty),
};

const errors = [];
if (!/^ORD-\\d+$/.test(order.order_id)) errors.push('order_id must look like ORD-1234');
if (!['online', 'showroom', 'phone', 'trade'].includes(order.channel))
  errors.push('channel must be online, showroom, phone or trade');
if (!/^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$/.test(order.customer_email))
  errors.push('customer_email is not a valid email address');
if (!order.sku) errors.push('sku is required');
if (!Number.isInteger(order.qty) || order.qty < 1 || order.qty > 1000)
  errors.push('qty must be a whole number from 1 to 1000');

return { json: { valid: errors.length === 0, errors, order } };`;

const decideJs = `// Decide what happens to the order, using the stock figures from the SQL query.
const order = $('Validate order').item.json.order;
const s = $json; // empty when the SKU is not in the product list
const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);

let decision;
let reason;
if (!s.sku) {
  decision = 'needs_review';
  reason = \`Unknown SKU \${order.sku}: not in the product list\`;
} else if (!s.active) {
  decision = 'needs_review';
  reason = \`\${s.sku} is discontinued\`;
} else if (s.best_single_warehouse >= order.qty) {
  decision = 'reserve';
  reason = \`\${s.available} available across warehouses\`;
} else {
  decision = 'backorder';
  reason =
    s.available >= order.qty
      ? \`\${s.available} available in total, but no single warehouse holds \${order.qty}\`
      : \`Only \${Math.max(s.available, 0)} available, \${order.qty} ordered\`;
  reason += s.incoming
    ? \`; \${s.incoming} on order, next delivery \${day(s.next_delivery)}\`
    : '; nothing on order';
}

const remainingAfter = s.sku ? s.available - (decision === 'reserve' ? order.qty : 0) : null;
const reorderNeeded =
  decision === 'reserve' && remainingAfter < s.reorder_point && Number(s.incoming) === 0;

return {
  json: {
    order,
    stock: s.sku ? s : null,
    decision,
    reason,
    remaining_after: remainingAfter,
    reorder_needed: reorderNeeded,
  },
};`;

const orderNodes = [
  sticky(
    '## New order → stock check\nReceives an order by webhook, records it once, checks stock with SQL and then reserves it, backorders it or flags it for review. Every path answers the caller with a clear status.\n\n**Statuses:** 400 invalid · 200 duplicate · 201 reserved · 202 backorder · 422 needs review\n\nErrors go to the *Order workflow errors* workflow, which logs them to `workflow_errors`.',
    [-60, -420],
    560,
    260,
    4,
  ),
  node('New order', 'n8n-nodes-base.webhook', 2, [0, 0], {
    httpMethod: 'POST',
    path: 'orders',
    responseMode: 'responseNode',
    options: {},
  }, { webhookId: randomUUID() }),
  code('Validate order', [220, 0], validateJs),
  ifNode('Valid?', [440, 0], [isTrue('={{ $json.valid }}')]),
  respond('400 Invalid order', [660, 200], 400, `{ status: 'invalid', errors: $json.errors }`),
  pg(
    'Record order once',
    [660, -20],
    sql`
-- Insert the order; a repeated order_id is skipped instead of creating a duplicate.
with inserted as (
  insert into orders (order_id, channel, customer_email, sku, qty)
  values ($1, $2, $3, $4, $5::int)
  on conflict (order_id) do nothing
  returning order_id
)
select $1::text as order_id,
       exists (select 1 from inserted) as is_new,
       (select status from orders where order_id = $1::text) as existing_status`,
    "={{ [$json.order.order_id, $json.order.channel, $json.order.customer_email, $json.order.sku, $json.order.qty] }}",
  ),
  ifNode('New order?', [880, -20], [isTrue('={{ $json.is_new }}')]),
  respond(
    '200 Duplicate',
    [1100, 180],
    200,
    `{ status: 'duplicate', order_id: $json.order_id, existing_status: $json.existing_status }`,
  ),
  pg(
    'Check stock',
    [1100, -40],
    sql`
-- Stock for one SKU across warehouses, plus what is already on order from suppliers.
select p.sku,
       p.name,
       p.active,
       p.reorder_point,
       coalesce(sum(i.on_hand), 0)::int                as on_hand,
       coalesce(sum(i.reserved), 0)::int               as reserved,
       coalesce(sum(i.on_hand - i.reserved), 0)::int   as available,
       coalesce(max(i.on_hand - i.reserved), 0)::int   as best_single_warehouse,
       (select coalesce(sum(po.qty), 0)::int
          from purchase_orders po
         where po.sku = p.sku and po.status = 'open')  as incoming,
       (select min(po.expected_date)
          from purchase_orders po
         where po.sku = p.sku and po.status = 'open')  as next_delivery
  from products p
  left join inventory i on i.sku = p.sku
 where p.sku = $1
 group by p.sku`,
    "={{ [$('Validate order').item.json.order.sku] }}",
    { alwaysOutputData: true },
  ),
  code('Decide', [1320, -40], decideJs),
  node('Route', 'n8n-nodes-base.switch', 3, [1540, -40], {
    rules: {
      values: ['reserve', 'backorder', 'needs_review'].map((key) => ({
        conditions: {
          options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
          conditions: [
            cond('={{ $json.decision }}', { type: 'string', operation: 'equals' }, key),
          ],
          combinator: 'and',
        },
        renameOutput: true,
        outputKey: key,
      })),
    },
    options: {},
  }),
  pg(
    'Reserve stock',
    [1780, -240],
    sql`
-- Reserve from the warehouse with the most free stock. The guard (on_hand - reserved >= qty)
-- is checked again here, so two orders arriving together cannot both take the last units.
with pick as (
  select warehouse
    from inventory
   where sku = $1 and on_hand - reserved >= $2::int
   order by on_hand - reserved desc
   limit 1
   for update
), reserved as (
  update inventory i
     set reserved = i.reserved + $2::int
    from pick
   where i.sku = $1 and i.warehouse = pick.warehouse
  returning i.warehouse
)
update orders
   set status    = case when exists (select 1 from reserved) then 'reserved' else 'backorder' end,
       warehouse = (select warehouse from reserved)
 where order_id = $3
returning order_id, status, warehouse`,
    "={{ [$json.order.sku, $json.order.qty, $json.order.order_id] }}",
  ),
  // False when another order took the last units between the stock check and this reservation.
  ifNode('Reserved?', [2000, -240], [
    cond('={{ $json.status }}', { type: 'string', operation: 'equals' }, 'reserved'),
  ]),
  ifNode('Below reorder point?', [2220, -320], [isTrue("={{ $('Decide').item.json.reorder_needed }}")]),
  pg(
    'Raise reorder alert',
    [2440, -420],
    sql`
insert into stock_alerts (kind, sku, order_id, message)
values ('reorder', $1, $2, $3)
returning id`,
    "={{ [$('Decide').item.json.order.sku, $('Decide').item.json.order.order_id, `${$('Decide').item.json.order.sku} drops to ${$('Decide').item.json.remaining_after} available (reorder point ${$('Decide').item.json.stock.reorder_point}) with nothing on order`] }}",
  ),
  respond(
    '201 Reserved',
    [2660, -320],
    201,
    `{ status: $('Reserve stock').item.json.status, order_id: $('Reserve stock').item.json.order_id, warehouse: $('Reserve stock').item.json.warehouse, available_after: $('Decide').item.json.remaining_after, reorder_alert: $('Decide').item.json.reorder_needed }`,
  ),
  pg(
    'Backorder and alert',
    [2220, -40],
    sql`
with marked as (
  update orders set status = 'backorder' where order_id = $1 returning order_id
)
insert into stock_alerts (kind, sku, order_id, message)
select 'backorder', $2, order_id, $3 from marked
returning id, order_id, message`,
    "={{ [$('Decide').item.json.order.order_id, $('Decide').item.json.order.sku, $('Decide').item.json.decision === 'reserve' ? 'Another order took the last units while this one was being processed' : $('Decide').item.json.reason] }}",
  ),
  respond(
    '202 Backorder',
    [2440, -40],
    202,
    `{ status: 'backorder', order_id: $json.order_id, reason: $json.message }`,
  ),
  pg(
    'Flag for review',
    [1780, 160],
    sql`
with marked as (
  update orders set status = 'needs_review' where order_id = $1 returning order_id
)
insert into stock_alerts (kind, sku, order_id, message)
select 'needs_review', $2, order_id, $3 from marked
returning id, order_id, message`,
    "={{ [$json.order.order_id, $json.order.sku, $json.reason] }}",
  ),
  respond(
    '422 Needs review',
    [2000, 160],
    422,
    `{ status: 'needs_review', order_id: $json.order_id, reason: $json.message }`,
  ),
];

const orderConnections = connect([
  ['New order', 'Validate order'],
  ['Validate order', 'Valid?'],
  ['Valid?', 'Record order once', 0],
  ['Valid?', '400 Invalid order', 1],
  ['Record order once', 'New order?'],
  ['New order?', 'Check stock', 0],
  ['New order?', '200 Duplicate', 1],
  ['Check stock', 'Decide'],
  ['Decide', 'Route'],
  ['Route', 'Reserve stock', 0],
  ['Route', 'Backorder and alert', 1],
  ['Route', 'Flag for review', 2],
  ['Reserve stock', 'Reserved?'],
  ['Reserved?', 'Below reorder point?', 0],
  ['Reserved?', 'Backorder and alert', 1],
  ['Below reorder point?', 'Raise reorder alert', 0],
  ['Below reorder point?', '201 Reserved', 1],
  ['Raise reorder alert', '201 Reserved'],
  ['Backorder and alert', '202 Backorder'],
  ['Flag for review', '422 Needs review'],
]);

/* ------------------------------------------------------------------ */
/* 2. Daily data check                                                 */
/* ------------------------------------------------------------------ */

const checksSql = sql`
-- Each block is one data check. Every row returned is one issue to look at.

-- 1. More reserved than on hand: impossible, so a count or a reservation is wrong.
select 'reserved_exceeds_on_hand' as check_name, i.sku as ref,
       i.warehouse || ': on hand ' || i.on_hand || ', reserved ' || i.reserved as detail
  from inventory i
 where i.reserved > i.on_hand

union all
-- 2. Stock reserved in inventory does not match the orders marked as reserved.
select 'reservation_mismatch', x.sku,
       'inventory has ' || x.inv || ' reserved, reserved orders total ' || x.ord
  from (select coalesce(i.sku, o.sku) as sku, coalesce(i.inv, 0) as inv, coalesce(o.ord, 0) as ord
          from (select sku, sum(reserved) as inv from inventory group by sku) i
          full join (select sku, sum(qty) as ord from orders where status = 'reserved' group by sku) o
            on o.sku = i.sku) x
 where x.inv <> x.ord

union all
-- 3. Orders for a SKU that is not in the product list.
select 'order_unknown_sku', o.order_id, 'SKU ' || o.sku || ' is not in products'
  from orders o
  left join products p on p.sku = o.sku
 where p.sku is null

union all
-- 4. Below the reorder point with nothing on order.
select 'reorder_needed', p.sku,
       'available ' || s.available || ', reorder point ' || p.reorder_point || ', no open purchase order'
  from products p
  join (select sku, sum(on_hand - reserved) as available from inventory group by sku) s on s.sku = p.sku
 where p.active
   and s.available < p.reorder_point
   and not exists (select 1 from purchase_orders po where po.sku = p.sku and po.status = 'open')

union all
-- 5. Supplier deliveries that are late.
select 'po_overdue', po.po_id,
       po.sku || ' was expected ' || po.expected_date || ', ' || (current_date - po.expected_date) || ' days late'
  from purchase_orders po
 where po.status = 'open' and po.expected_date < current_date

union all
-- 6. Still buying a product that has been discontinued.
select 'po_for_inactive_product', po.po_id,
       po.sku || ' is discontinued but has an open order for ' || po.qty
  from purchase_orders po
  join products p on p.sku = po.sku
 where po.status = 'open' and not p.active

order by 1, 2`;

const summariseJs = `// Group the issues by check, so the summary reads like a short report.
const issues = $input.all().map((i) => i.json).filter((r) => r.check_name);
const byCheck = {};
for (const r of issues) (byCheck[r.check_name] ??= []).push(\`\${r.ref}: \${r.detail}\`);

const lines = Object.entries(byCheck).map(
  ([check, rows]) => \`- \${check} (\${rows.length})\\n    \` + rows.join('\\n    '),
);
const summary = issues.length
  ? \`Daily data check found \${issues.length} issue(s):\\n\` + lines.join('\\n')
  : 'Daily data check: no issues found.';

return [{ json: { issue_count: issues.length, by_check: byCheck, issues, summary } }];`;

const checkNodes = [
  sticky(
    '## Daily data check\nRuns at 7:00 Sydney time (or on demand) and looks for data that does not add up: impossible stock, reservations that don\'t match orders, unknown SKUs, low stock with nothing on order, late supplier deliveries and orders for discontinued products.\n\nEach run is saved to `data_check_runs` with every issue found.',
    [-60, -380],
    560,
    240,
    4,
  ),
  node('Every day at 7:00', 'n8n-nodes-base.scheduleTrigger', 1.2, [0, -60], {
    rule: { interval: [{ field: 'cronExpression', expression: '0 7 * * *' }] },
  }),
  node('Run now', 'n8n-nodes-base.manualTrigger', 1, [0, 120], {}),
  pg('Run data checks', [240, 40], checksSql, null, { alwaysOutputData: true }),
  code('Summarise', [480, 40], summariseJs, 'runOnceForAllItems'),
  pg(
    'Save run',
    [720, 40],
    sql`
insert into data_check_runs (issue_count, issues)
values ($1::int, $2::jsonb)
returning id, run_at, issue_count`,
    '={{ [$json.issue_count, JSON.stringify($json.issues)] }}',
  ),
];
const checkConnections = connect([
  ['Every day at 7:00', 'Run data checks'],
  ['Run now', 'Run data checks'],
  ['Run data checks', 'Summarise'],
  ['Summarise', 'Save run'],
]);

/* ------------------------------------------------------------------ */
/* 3. Error logger                                                     */
/* ------------------------------------------------------------------ */

const errorNodes = [
  node('When a workflow fails', 'n8n-nodes-base.errorTrigger', 1, [0, 0], {}),
  pg(
    'Log the error',
    [240, 0],
    sql`
insert into workflow_errors (workflow, node, message, execution)
values ($1, $2, $3, $4)
returning id`,
    '={{ [$json.workflow.name, $json.execution.lastNodeExecuted, $json.execution.error.message, String($json.execution.id)] }}',
  ),
];
const errorConnections = connect([['When a workflow fails', 'Log the error']]);

mkdirSync('workflows', { recursive: true });
const files = {
  'workflows/order-stock-check.json': workflow('orderStockCheck1', 'New order → stock check', orderNodes, orderConnections, {
    errorWorkflow: ERROR_WORKFLOW_ID,
  }),
  'workflows/daily-data-check.json': workflow('dailyDataCheck01', 'Daily data check', checkNodes, checkConnections, {
    errorWorkflow: ERROR_WORKFLOW_ID,
  }),
  'workflows/order-workflow-errors.json': workflow(ERROR_WORKFLOW_ID, 'Order workflow errors', errorNodes, errorConnections),
};
for (const [file, wf] of Object.entries(files)) writeFileSync(file, JSON.stringify(wf, null, 2) + '\n');
console.log('Wrote', Object.keys(files).join(', '));
