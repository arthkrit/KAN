import { readFile } from 'node:fs/promises';

const SEED_SQL = new URL('./seed.sql', import.meta.url);

export async function seed(client) {
  await client.query(await readFile(SEED_SQL, 'utf8'));
}
