import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectProject } from './projects.mjs';

test('accepts a project only when its manifest has a dev script', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'launchpad-'));
  try {
    await writeFile(join(folder, 'package.json'), JSON.stringify({ name: 'sample-app', scripts: { dev: 'vite' } }));
    assert.equal((await inspectProject(folder)).name, 'sample-app');
    await writeFile(join(folder, 'package.json'), JSON.stringify({ scripts: {} }));
    await assert.rejects(inspectProject(folder), /scripts\.dev/);
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test('rejects a missing folder and malformed manifest', async () => {
  await assert.rejects(inspectProject(''), /Choose a project folder/);
  const folder = await mkdtemp(join(tmpdir(), 'launchpad-'));
  try {
    await mkdir(join(folder, 'empty'));
    await assert.rejects(inspectProject(join(folder, 'empty')), /package\.json/);
  } finally { await rm(folder, { recursive: true, force: true }); }
});


