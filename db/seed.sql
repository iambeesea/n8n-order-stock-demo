-- Demo data. Problems are planted on purpose for the daily data check to find:
--   HTR-ELEC-9    the showroom has more reserved than on hand (impossible), and its
--                 reservations don't match any reserved order
--   SAU-BARREL-4  a reservation with no matching order
--   ACC-BUCKET    order ORD-1004 is "reserved" but no stock is reserved for it
--   ORD-1003      an order for a SKU that is not in the product list
--   CAB-IR-2      below its reorder point with nothing on order
--   ACC-THERMO    supplier delivery PO-2202 is overdue and still open
--   LEGACY-STOVE  discontinued, but purchase order PO-2204 is still open
truncate stock_alerts, workflow_errors, data_check_runs, orders, purchase_orders, inventory, products restart identity cascade;

insert into products (sku, name, category, supplier, reorder_point, unit_cost, active) values
  ('HTR-WOOD-16',  'Wood-fired heater 16 kW',        'Heaters',     'Nordic Heat Oy',      3,  2850.00, true),
  ('HTR-ELEC-9',   'Electric heater 9 kW',           'Heaters',     'Nordic Heat Oy',      4,  1490.00, true),
  ('HTR-CTRL-1',   'Heater control panel',           'Heaters',     'Nordic Heat Oy',      5,   420.00, true),
  ('SAU-BARREL-4', 'Barrel sauna, 4 person',         'Saunas',      'Baltic Timber AB',    1, 11900.00, true),
  ('SAU-CABIN-6',  'Indoor cabin sauna, 6 person',   'Saunas',      'Baltic Timber AB',    1, 14500.00, true),
  ('CAB-IR-2',     'Infrared cabin, 2 person',       'Saunas',      'Baltic Timber AB',    2,  4200.00, true),
  ('ACC-STONES',   'Sauna stones 20 kg',             'Accessories', 'Nordic Heat Oy',     20,    38.00, true),
  ('ACC-BUCKET',   'Bucket and ladle set',           'Accessories', 'Aspen Craft GmbH',   10,    46.00, true),
  ('ACC-THERMO',   'Thermometer and hygrometer',     'Accessories', 'Aspen Craft GmbH',   10,    29.00, true),
  ('LEGACY-STOVE', 'Discontinued stove model',       'Heaters',     'Nordic Heat Oy',      0,  1990.00, false);

insert into inventory (sku, warehouse, on_hand, reserved) values
  ('HTR-WOOD-16',  'Nowra warehouse',   6, 1),
  ('HTR-WOOD-16',  'Sydney showroom',   1, 0),
  ('HTR-ELEC-9',   'Nowra warehouse',   8, 2),
  ('HTR-ELEC-9',   'Sydney showroom',   1, 2),
  ('HTR-CTRL-1',   'Nowra warehouse',  12, 0),
  ('SAU-BARREL-4', 'Nowra warehouse',   2, 1),
  ('SAU-CABIN-6',  'Nowra warehouse',   0, 0),
  ('CAB-IR-2',     'Nowra warehouse',   1, 0),
  ('ACC-STONES',   'Nowra warehouse',  64, 4),
  ('ACC-STONES',   'Sydney showroom',  10, 0),
  ('ACC-BUCKET',   'Nowra warehouse',  25, 0),
  ('ACC-THERMO',   'Nowra warehouse',  11, 0);

insert into purchase_orders (po_id, sku, qty, status, expected_date) values
  ('PO-2201', 'SAU-CABIN-6',  2,  'open',      current_date + 21),
  ('PO-2202', 'ACC-THERMO',   30, 'open',      current_date - 9),
  ('PO-2203', 'HTR-WOOD-16',  4,  'received',  current_date - 30),
  ('PO-2204', 'LEGACY-STOVE', 2,  'open',      current_date + 14);

insert into orders (order_id, channel, customer_email, sku, qty, status, warehouse, created_at) values
  ('ORD-1001', 'online',   'mia.tan@example.com',    'HTR-WOOD-16', 1, 'reserved', 'Nowra warehouse', now() - interval '2 days'),
  ('ORD-1002', 'showroom', 'j.harris@example.com',   'ACC-STONES',  4, 'reserved', 'Nowra warehouse', now() - interval '1 day'),
  ('ORD-1003', 'phone',    'tradie@example.com',     'HTR-ELEC-12', 1, 'received', null,              now() - interval '1 day'),
  ('ORD-1004', 'trade',    'build.co@example.com',   'ACC-BUCKET',  2, 'reserved', 'Nowra warehouse', now() - interval '5 hours');
