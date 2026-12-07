import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, relative, resolve, sep, join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

async function waitFor(check, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  }
  throw new Error('Timed out waiting for the launchpad integration fixture.');
}

async function copyApp() {
  const temp = await mkdtemp(join(tmpdir(), 'launchpad-server-'));
  await cp(appRoot, temp, {
    recursive: true,
    filter(source) {
      const path = relative(appRoot, source).split(sep).join('/');
      return path !== 'data/projects.json' && !path.split('/').includes('node_modules');
    }
  });
  await mkdir(join(temp, 'data'), { recursive: true });
  await writeFile(join(temp, 'data', 'projects.json'), '[]\n');
  return temp;
}

async function startApp(temp, env = {}) {
  const server = spawn(process.execPath, ['server.mjs'], { cwd: temp, env: { ...process.env, ...env, PORT: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  server.stdout.setEncoding('utf8');
  server.stdout.on('data', (chunk) => { output += chunk; });
  let address;
  try { address = await waitFor(() => output.match(/http:\/\/127\.0\.0\.1:(\d+)/)?.[1]); }
  catch (error) { server.kill(); throw error; }
  const origin = `http://127.0.0.1:${address}`;
  return {
    server,
    request: (url, options) => fetch(`${origin}${url}`, { ...options, headers: { connection: 'close', ...options?.headers } })
  };
}

async function stopApp(server, request, id) {
  if (server.exitCode !== null) return;
  if (id) {
    try { await request(`/api/projects/${id}/stop`, { method: 'POST' }); } catch {}
  }
  const exited = new Promise((resolveExit) => server.once('exit', resolveExit));
  server.kill('SIGINT');
  await Promise.race([exited, new Promise((resolveTimeout) => setTimeout(resolveTimeout, 3000))]);
  if (server.exitCode === null) {
    server.kill();
    await Promise.race([exited, new Promise((resolveTimeout) => setTimeout(resolveTimeout, 1000))]);
  }
  assert.ok(server.exitCode !== null || server.signalCode !== null, 'server exits during test cleanup');
}

test('failed starts release the reservation; concurrent starts launch once and can restart after exit', async () => {
  const temp = await copyApp();
  let server, request, id;
  try {
    ({ server, request } = await startApp(temp));

    const fixture = join(temp, 'fixture');
    const starts = join(fixture, 'starts.txt');
    await mkdir(fixture);
    await writeFile(join(fixture, 'package.json'), JSON.stringify({ name: 'concurrency-fixture', scripts: { dev: 'node dev.mjs' } }));
    await writeFile(join(fixture, 'dev.mjs'), `import { appendFile } from 'node:fs/promises';\nawait appendFile(${JSON.stringify(starts)}, 'started\\n');\nsetTimeout(() => process.exit(0), 1200);\n`);

    const add = await request('/api/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: fixture }) });
    assert.equal(add.status, 201);
    ({ id } = await add.json());

    await rm(join(fixture, 'package.json'));
    const invalidProject = await request(`/api/projects/${id}/start`, { method: 'POST' });
    assert.equal(invalidProject.status, 400);
    await writeFile(join(fixture, 'package.json'), JSON.stringify({ name: 'concurrency-fixture', scripts: { dev: 'launchpad-command-that-does-not-exist' } }));
    const failedChild = await request(`/api/projects/${id}/start`, { method: 'POST' });
    assert.equal(failedChild.status, 202);
    await waitFor(async () => (await (await request(`/api/projects/${id}/logs`)).json()).text.includes('Process ended'));
    await writeFile(join(fixture, 'package.json'), JSON.stringify({ name: 'concurrency-fixture', scripts: { dev: 'node dev.mjs' } }));

    const firstPair = await Promise.all([
      request(`/api/projects/${id}/start`, { method: 'POST' }),
      request(`/api/projects/${id}/start`, { method: 'POST' })
    ]);
    assert.deepEqual(firstPair.map((response) => response.status).sort(), [202, 409]);
    await waitFor(async () => {
      try { return (await readFile(starts, 'utf8')).includes('started'); } catch { return false; }
    });
    const stopped = await request(`/api/projects/${id}/stop`, { method: 'POST' });
    assert.equal(stopped.status, 200);
    assert.equal((await stopped.json()).stopped, true);
    await waitFor(async () => (await (await request(`/api/projects/${id}/logs`)).json()).text.includes('Process ended'));
    const oneStart = (await readFile(starts, 'utf8')).trim().split(/\r?\n/);
    assert.deepEqual(oneStart, ['started']);

    const restart = await request(`/api/projects/${id}/start`, { method: 'POST' });
    assert.equal(restart.status, 202);
    await waitFor(async () => (await (await request('/api/projects')).json())[0]?.running === false);
    assert.deepEqual((await readFile(starts, 'utf8')).trim().split(/\r?\n/), ['started', 'started']);
  } finally {
    if (server) await stopApp(server, request, id);
    await rm(temp, { recursive: true, force: true });
  }
});

test('a missing npm executable closes its child and permits a retry', async () => {
  const temp = await copyApp();
  let server, request, id;
  try {
    const emptyPath = join(temp, 'empty-path');
    await mkdir(emptyPath);
    ({ server, request } = await startApp(temp, { PATH: emptyPath }));
    const fixture = join(temp, 'fixture');
    await mkdir(fixture);
    await writeFile(join(fixture, 'package.json'), JSON.stringify({ name: 'missing-npm-fixture', scripts: { dev: 'node dev.mjs' } }));
    const add = await request('/api/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: fixture }) });
    assert.equal(add.status, 201);
    ({ id } = await add.json());

    const failed = await request(`/api/projects/${id}/start`, { method: 'POST' });
    assert.equal(failed.status, 202);
    await waitFor(async () => (await (await request(`/api/projects/${id}/logs`)).json()).text.includes('Process ended'));
    assert.equal((await request(`/api/projects/${id}/start`, { method: 'POST' })).status, 202);
  } finally {
    if (server) await stopApp(server, request, id);
    await rm(temp, { recursive: true, force: true });
  }
});

test('SIGTERM waits for an active dev process to close', { skip: process.platform === 'win32' }, async () => {
  const temp = await copyApp();
  let server, request, id;
  try {
    ({ server, request } = await startApp(temp));
    const fixture = join(temp, 'fixture');
    const pidFile = join(fixture, 'pid.txt');
    await mkdir(fixture);
    await writeFile(join(fixture, 'package.json'), JSON.stringify({ name: 'shutdown-fixture', scripts: { dev: 'node dev.mjs' } }));
    await writeFile(join(fixture, 'dev.mjs'), `import { writeFile } from 'node:fs/promises';\nawait writeFile(${JSON.stringify(pidFile)}, String(process.pid));\nsetInterval(() => {}, 1000);\n`);
    const add = await request('/api/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: fixture }) });
    assert.equal(add.status, 201);
    ({ id } = await add.json());
    assert.equal((await request(`/api/projects/${id}/start`, { method: 'POST' })).status, 202);
    const pid = Number(await waitFor(async () => {
      try { return await readFile(pidFile, 'utf8'); } catch { return false; }
    }));
    assert.ok(pid > 0);

    const exited = new Promise((resolveExit) => server.once('exit', resolveExit));
    server.kill('SIGTERM');
    const exit = await Promise.race([exited, new Promise((_, reject) => setTimeout(() => reject(new Error('SIGTERM shutdown timed out.')), 6000))]);
    assert.equal(exit.code, 0);
    await waitFor(() => {
      try { process.kill(pid, 0); return false; }
      catch (error) { if (error.code === 'ESRCH') return true; throw error; }
    });
  } finally {
    if (server) await stopApp(server, request, id);
    await rm(temp, { recursive: true, force: true });
  }
});
