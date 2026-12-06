import { readFile, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';

export async function inspectProject(path) {
  if (typeof path !== 'string' || !path.trim()) throw new Error('Choose a project folder first.');
  const folder = await realpath(path.trim());
  if (!(await stat(folder)).isDirectory()) throw new Error('The selected path is not a folder.');
  let manifest;
  try { manifest = JSON.parse(await readFile(join(folder, 'package.json'), 'utf8')); }
  catch { throw new Error('This folder needs a readable package.json.'); }
  if (typeof manifest.scripts?.dev !== 'string' || !manifest.scripts.dev.trim()) throw new Error('Add a scripts.dev entry to package.json before registering this project.');
  return { folder, name: String(manifest.name || folder.split(/[\\/]/).filter(Boolean).at(-1) || 'Untitled project').slice(0, 80), script: manifest.scripts.dev };
}
