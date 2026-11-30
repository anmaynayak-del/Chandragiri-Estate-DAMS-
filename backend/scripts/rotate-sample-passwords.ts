import { randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { prisma } from '../src/db/prisma';

async function main() {
  const candidates = [{ username: 'admin', sample: 'admin123' }, { username: 'user', sample: 'user123' }];
  const replacements: Array<{ username: string; password: string; hash: string }> = [];
  for (const candidate of candidates) {
    const account = await prisma.user.findUnique({ where: { username: candidate.username } });
    if (account && await bcrypt.compare(candidate.sample, account.password_hash)) {
      const password = randomBytes(18).toString('base64url');
      replacements.push({ username: account.username, password, hash: await bcrypt.hash(password, 12) });
    }
  }
  if (replacements.length) {
    await prisma.$transaction(replacements.map((replacement) => prisma.user.update({
      where: { username: replacement.username },
      data: { password_hash: replacement.hash, updated_at: Date.now() },
    })));
  }
  console.log(JSON.stringify(replacements.map(({ username, password }) => ({ username, password }))));
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
