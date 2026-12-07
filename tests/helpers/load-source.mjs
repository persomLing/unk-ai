import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';

// Extensionless paths follow the migrated source when it exists.
export function loadSource(path) {
  const filename = path instanceof URL ? fileURLToPath(path) : path;
  const extension = extname(filename);
  if (extension) {
    const code = readFileSync(filename, 'utf8');
    return extension === '.ts' ? stripTypeScriptTypes(code, { mode: 'strip' }) : code;
  }

  let code;
  try {
    code = readFileSync(filename + '.ts', 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return readFileSync(filename + '.js', 'utf8');
  }
  return stripTypeScriptTypes(code, { mode: 'strip' });
}
