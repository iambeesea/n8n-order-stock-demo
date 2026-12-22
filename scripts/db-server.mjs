// Runs a local Postgres-compatible database (PGlite) on port 5433 for the demo.
// Data is kept in ./pgdata. Usage: node scripts/db-server.mjs [--reset]
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { readFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.join(root, 'pgdata');
if (process.argv.includes('--reset')) rmSync(dataDir, { recursive: true, force: true });

const db = await PGlite.create(dataDir);
await db.exec(readFileSync(path.join(root, 'db/schema.sql'), 'utf8'));
const { rows } = await db.query('select count(*)::int as n from products');
if (rows[0].n === 0 || process.argv.includes('--reset')) {
  await db.exec(readFileSync(path.join(root, 'db/seed.sql'), 'utf8'));
  console.log('Seeded demo data.');
}
const server = new PGLiteSocketServer({ db, port: 5433, host: '127.0.0.1', maxConnections: 20 });
await server.start();
console.log('Database ready on 127.0.0.1:5433');
