import '../src/config/local';
import bcrypt from 'bcryptjs';
import { db } from '../src/db/estate';

async function main() {
  const username = process.env.ADMIN_USERNAME?.trim();
  const password = process.env.ADMIN_PASSWORD;
  if (!username || !password || password.length < 12 || bcrypt.truncates(password)) {
    throw new Error('Set ADMIN_USERNAME and ADMIN_PASSWORD. Use at least 12 characters and no more than 72 UTF-8 bytes for the password.');
  }
  if (await db.user.findFirst({ where: { username } })) throw new Error('The username is already in use');
  const now = Date.now();
  await db.user.create({ data: {
    username, password_hash: await bcrypt.hash(password, 12), role: 'admin', created_at: now, updated_at: now,
  } });
  console.log(`Created administrator ${username}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Administrator creation failed');
  process.exitCode = 1;
});
