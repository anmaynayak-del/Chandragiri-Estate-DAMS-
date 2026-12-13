import { readFile, readdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, relative, resolve, sep } from 'node:path';
import { buildCacheHeaders, isVersionedAsset } from './cache-headers.mjs';

const project = resolve(fileURLToPath(new URL('..', import.meta.url)));
const output = join(project, 'out');
async function files(directory) {
  const result = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) result.push(...await files(path));
    else if (entry.isFile()) result.push('/' + relative(output, path).split(sep).join('/'));
  }
  return result;
}
const paths = await files(join(output, '_next', 'static'));
const base = await readFile(join(project, 'public', '_headers'), 'utf8');
const { headers, assets } = buildCacheHeaders(base, paths);
await writeFile(join(output, '_headers'), headers);
console.log(`Cache headers: ${assets.length} versioned assets cached; HTML, APIs and unversioned files remain no-store.`);
if (paths.filter(isVersionedAsset).length > assets.length) console.warn('Header-rule limit reached: additional assets remain no-store.');
