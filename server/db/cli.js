import pg from 'pg';
import { migrate } from './migrate.js';
import { loadEnv } from './env.js';

loadEnv();

const command = process.argv[2];
const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set');
  process.exit(1);
}

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  if (command === 'migrate') {
    const applied = await migrate(client);
    console.log(applied.length ? `applied: ${applied.join(', ')}` : 'nothing to apply');
  } else if (command === 'seed') {
    const { seed } = await import('./seed.js');
    await seed(client);
    console.log('seeded');
  } else {
    console.error('usage: node db/cli.js migrate|seed');
    process.exitCode = 1;
  }
} catch (err) {
  console.error(err.message);
  if (err.detail) console.error(`detail: ${err.detail}`);
  if (err.position) console.error(`position: ${err.position}`);
  process.exitCode = 1;
} finally {
  await client.end();
}
