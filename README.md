# n8n order and stock-check workflows

A working n8n demo for a supplier that sells from a warehouse and a showroom. Orders arrive by webhook, are checked against stock with SQL, and are reserved, backordered or flagged for a person to review. A daily workflow checks the data for things that don't add up, and an error workflow logs any failure.

The business, products and customers are made up. The workflows, SQL and tests are real and run end to end.

| Workflow | Trigger | What it does |
|---|---|---|
| **New order → stock check** | Webhook `POST /webhook/orders` | Validates the order, records it once, checks stock, then reserves it, backorders it or flags it for review |
| **Daily data check** | Every day at 7:00 Sydney time, or on demand | Runs six SQL checks and saves every issue found |
| **Order workflow errors** | When either workflow fails | Logs the workflow, the node that failed, the message and the execution ID |

![The order workflow in n8n](docs/order-stock-check.png)

## 1. New order → stock check

```
New order (webhook)
  → Validate order ──invalid──→ 400, with every problem listed
  → Record order once ──already seen──→ 200 duplicate, with its existing status
  → Check stock (SQL)
  → Decide
  → Route
      reserve      → Reserve stock → Reserved?
                       yes → Below reorder point? → (Raise reorder alert) → 201 reserved
                       no  → Backorder and alert → 202 backorder (another order took the last units)
      backorder    → Backorder and alert → 202 backorder, with the reason and next delivery
      needs_review → Flag for review     → 422 needs review (unknown SKU or discontinued)
```

A real run: the green path is the one this order took, including a reorder alert.

![A run of the order workflow](docs/order-stock-check-run.png)

**Example request**

```bash
curl -X POST http://localhost:5678/webhook/orders \
  -H 'content-type: application/json' \
  -d '{"order_id":"ORD-2001","channel":"online","customer_email":"amy@example.com","sku":"ACC-STONES","qty":6}'
```

```json
{ "status": "reserved", "order_id": "ORD-2001", "warehouse": "Nowra warehouse", "available_after": 64, "reorder_alert": false }
```

**Responses**

| Status | When |
|---|---|
| `201` reserved | Enough free stock in one warehouse |
| `202` backorder | Not enough stock, enough only when warehouses are added together, or another order took the last units first |
| `422` needs review | The SKU isn't in the product list, or the product is discontinued |
| `200` duplicate | The same `order_id` was already received |
| `400` invalid | The payload failed validation (every problem is listed, not just the first) |

## 2. Daily data check

![A run of the daily data check](docs/daily-data-check-run.png)

Each check is one block of a single SQL query, so every row returned is one issue:

1. **Reserved more than on hand.** Impossible, so a stock count or a reservation is wrong.
2. **Reservations that don't match orders.** Compares reserved stock per SKU with the orders marked as reserved (a full outer join of two aggregates).
3. **Orders for unknown SKUs.** A left join to products where no product matches.
4. **Below the reorder point with nothing on order.** Aggregated stock per SKU, plus a `not exists` subquery on open purchase orders.
5. **Late supplier deliveries.** Open purchase orders past their expected date, with the number of days late.
6. **Buying a discontinued product.** Open purchase orders for inactive products.

The *Summarise* node groups the issues by check into a short report, and *Save run* stores the run with every issue as JSON in `data_check_runs`. On fresh seed data it finds 8 issues across all six checks. Orders sent afterwards can add more.

## Design decisions

- **Each order is recorded once.** The insert uses `on conflict (order_id) do nothing`, so a webhook that is retried or sent twice can't create a second order. The duplicate gets a `200` with the original order's status.
- **Reservations can't oversell.** Two orders can both pass the stock check before either one reserves. So *Reserve stock* checks `on_hand - reserved >= qty` again inside the statement that reserves, and locks the row (`for update`). *Reserved?* then sends the order that missed out down the backorder path. A test sends two orders at once for the last unit and expects exactly one of each. The local database runs one statement at a time, so the test covers the workflow's timing, not Postgres row locking under heavy load.
- **One warehouse fills an order.** If stock is only enough when warehouses are added together, the order is backordered with that reason, so someone can decide whether to transfer stock.
- **Unknown SKUs are recorded, not rejected.** Orders come from outside systems, so the order is kept and flagged for a person to look at, rather than lost.
- **Every path answers the caller.** The webhook uses a *Respond to Webhook* node on each branch, with a status code the calling system can act on.
- **Failures are logged, then fixed at the root.** Testing sent a quantity of 99,999,999,999. It passed validation, failed in Postgres with "integer out of range", and the error workflow logged the workflow, node and message. The permanent fix was a validation rule (1 to 1,000), and a test now covers it.
- **Alerts are stored in a table.** In production, the *Raise reorder alert*, *Backorder and alert* and *Daily data check* nodes would also post to Slack or email. Here they write to `stock_alerts` and `data_check_runs` so the demo runs without outside accounts.

## Known limits

- **No sign-in on the webhook.** It only listens on this computer. Before real use, turn on header authentication on the webhook node.
- **A failed run is not picked up again automatically.** If a run fails after the order is recorded, sending it again returns `200 duplicate` with status `received`. The failure is in `workflow_errors`, but someone has to re-run it from n8n.
- **One product per order.** Orders with several lines would need an order-lines table and an all-or-nothing reservation.

![The error workflow](docs/order-workflow-errors.png)

## Run it yourself

Requires Node.js 24 or newer. Everything runs locally: n8n, and [PGlite](https://pglite.dev) as a Postgres-compatible database on port 5433.

```bash
npm install
node scripts/db-server.mjs --reset   # terminal 1: database with fresh demo data
./scripts/setup-n8n.sh               # imports the credential and workflows, then publishes them
source .env.demo && npx n8n start    # terminal 2: n8n on http://localhost:5678
node scripts/send-test-orders.mjs    # terminal 3: one order down each path
```

The test script covers ten cases and checks each response:

```
PASS  201  In stock: reserved from the warehouse with the most free stock
PASS  201  In stock, but drops below the reorder point with nothing on order: reorder alert
PASS  202  Not enough stock: backorder, with the next supplier delivery in the reason
PASS  202  Enough in total but split across warehouses: backorder
PASS  422  Unknown SKU: recorded and flagged for review
PASS  422  Discontinued product: flagged for review
PASS  200  Same order sent twice: no duplicate, original status returned
PASS  400  Invalid payload: every problem listed
PASS  400  Quantity too large for the database: rejected before it reaches SQL
PASS  201+202  Two orders at once for the last unit: one reserved, one backordered
All 10 cases passed
```

Run the daily check on demand with `npx n8n execute --id=dailyDataCheck01` (with `.env.demo` loaded), or open the workflow and click *Execute workflow*. To look at the data: `node scripts/query.mjs "select * from stock_alerts"`.

## Files

| Path | What it is |
|---|---|
| `workflows/*.json` | The three workflows, ready to import into n8n. They reference the database credential by name and contain no secrets. |
| `scripts/build-workflows.mjs` | Generates the workflow JSON from readable definitions, including the SQL and the Code node JavaScript |
| `db/schema.sql`, `db/seed.sql` | Tables and demo data, with the planted data problems listed at the top of the seed |
| `scripts/send-test-orders.mjs` | End-to-end tests for every path |
| `scripts/setup-n8n.sh`, `.env.demo` | Local n8n setup |
| `scripts/db-server.mjs`, `scripts/query.mjs` | Local database server, and a helper to run a query |
