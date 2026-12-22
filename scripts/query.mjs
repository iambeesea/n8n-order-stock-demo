// Runs one SQL query against the demo database and prints the rows. Usage: node scripts/query.mjs "select ..."
import pg from 'pg';
const client = new pg.Client({ host: '127.0.0.1', port: 5433, user: 'postgres', password: 'postgres', database: 'postgres' });
await client.connect();
const { rows } = await client.query(process.argv[2]);
console.table(rows);
await client.end();
