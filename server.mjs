import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import net from 'node:net';
import { promisify } from 'node:util';
import { inspectProject } from './src/projects.mjs';

const root = resolve(fileURLToPath(new URL('.', import.meta.url)));
const publicRoot = resolve(root, 'public');
const registry = resolve(root, 'data/projects.json');
const runExec = promisify(execFile);
const running = new Map();
const starting = new Set();
const output = new Map();
const projectPorts = new Map();
const commonPorts = [3000, 3001, 4173, 4321, 5000, 5173, 8000, 8080, 8081];
const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml' };

async function projects() { try { return JSON.parse(await readFile(registry, 'utf8')); } catch { return []; } }
async function save(rows) { await writeFile(registry, `${JSON.stringify(rows, null, 2)}\n`); }
function json(res, code, value) { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(value)); }
async function body(req) {
  let value = '';
  for await (const chunk of req) { value += chunk; if (value.length > 12_000) throw new Error('Request is too large.'); }
  return JSON.parse(value || '{}');
}
function allowedOrigin(req) {
  if (!req.headers.origin) return true;
  try {
    const origin = new URL(req.headers.origin);
    return origin.protocol === 'http:' && ['localhost', '127.0.0.1', '::1'].includes(origin.hostname) && origin.host === req.headers.host;
  } catch { return false; }
}
function append(id, chunk) {
  const next = `${output.get(id) ?? ''}${chunk}`;
  output.set(id, next.slice(-10_000));
}
function stopProcess(id) {
  const child = running.get(id);
  if (!child || child.exitCode !== null) return false;
  if (process.platform === 'win32' && child.pid) execFile('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], () => {});
  else { try { process.kill(-child.pid, 'SIGTERM'); } catch { try { child.kill('SIGTERM'); } catch {} } }
  return true;
}
function isOpen(port) {
  return new Promise((resolveOpen) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    const done = (value) => { socket.destroy(); resolveOpen(value); };
    socket.setTimeout(180); socket.once('connect', () => done(true)); socket.once('error', () => done(false)); socket.once('timeout', () => done(false));
  });
}
async function ports() {
  const open = await Promise.all(commonPorts.map(async (port) => (await isOpen(port) ? port : null)));
  return open.filter(Boolean).filter((port) => port !== Number(process.env.PORT || 4317));
}

const server = createServer(async (req, res) => {
  if (!allowedOrigin(req)) { res.writeHead(403).end('Only local requests are allowed.'); return; }
  let pathname;
  try { pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname); }
  catch { res.writeHead(400).end('Invalid path.'); return; }
  try {
    if (pathname === '/api/projects' && req.method === 'GET') {
      const rows = await projects();
      return json(res, 200, rows.map((project) => ({ ...project, running: running.get(project.id)?.exitCode === null, port: projectPorts.get(project.id) ?? null })));
    }
    if (pathname === '/api/ports' && req.method === 'GET') return json(res, 200, await ports());
    const route = pathname.match(/^\/api\/projects\/([\w-]+)\/(start|stop|logs)$/);
    if (route) {
      const [, id, action] = route;
      if (action === 'logs' && req.method === 'GET') return json(res, 200, { text: output.get(id) ?? '' });
      if (action === 'stop' && req.method === 'POST') return json(res, 200, { stopped: stopProcess(id) });
      if (action === 'start' && req.method === 'POST') {
        if (running.get(id)?.exitCode === null) return json(res, 409, { error: 'This project is already running.' });
        if (starting.has(id)) return json(res, 409, { error: 'This project is already starting.' });
        starting.add(id);
        try {
          const project = (await projects()).find((item) => item.id === id);
          if (!project) return json(res, 404, { error: 'Project not found.' });
          const check = await inspectProject(project.path);
          const occupied = await ports();
          if (shuttingDown) return json(res, 503, { error: 'Launchpad is shutting down.' });
          const child = spawn('npm', ['run', 'dev'], { cwd: check.folder, detached: process.platform !== 'win32', shell: process.platform === 'win32', windowsHide: true, env: { ...process.env, BROWSER: 'none' }, stdio: ['ignore', 'pipe', 'pipe'] });
          running.set(id, child); output.set(id, '');
          child.stdout.on('data', (chunk) => append(id, chunk)); child.stderr.on('data', (chunk) => append(id, chunk));
          child.on('error', (error) => append(id, `\n${error.message}`));
          child.on('close', (code, signal) => {
            append(id, `\nProcess ended (${signal ?? code ?? 'unknown'}).`);
            if (running.get(id) === child) { running.delete(id); projectPorts.delete(id); }
            finishShutdown();
          });
          void (async () => {
            for (let attempt = 0; attempt < 8 && child.exitCode === null; attempt += 1) {
              await new Promise((resolveWait) => setTimeout(resolveWait, 600));
              const found = (await ports()).find((port) => !occupied.includes(port));
              if (found) { projectPorts.set(id, found); break; }
            }
          })();
          return json(res, 202, { started: true, pid: child.pid });
        } finally { starting.delete(id); }
      }
    }
    if (pathname === '/api/projects' && req.method === 'POST') {
      const value = await body(req);
      const inspected = await inspectProject(value.path);
      const rows = await projects();
      if (rows.some((item) => item.path.toLowerCase() === inspected.folder.toLowerCase())) return json(res, 409, { error: 'That project is already on your board.' });
      const project = { id: randomUUID(), name: inspected.name, path: inspected.folder, addedAt: new Date().toISOString() };
      rows.push(project); await save(rows); return json(res, 201, project);
    }
    const file = resolve(publicRoot, `.${pathname === '/' ? '/index.html' : pathname}`);
    if (file !== publicRoot && !file.startsWith(publicRoot + sep)) { res.writeHead(403).end('Forbidden'); return; }
    if (!existsSync(file)) { res.writeHead(404).end('Not found'); return; }
    const content = await readFile(file);
    res.writeHead(200, { 'content-type': mime[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    res.end(content);
  } catch (error) {
    if (!res.headersSent) json(res, 400, { error: error.message || 'The request could not be completed.' });
    else res.destroy();
  }
});

let shuttingDown = false;
let serverClosed = false;
let shutdownTimer;
function finishShutdown() {
  if (shuttingDown && serverClosed && running.size === 0) {
    clearTimeout(shutdownTimer);
    process.exit(0);
  }
}
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const id of running.keys()) stopProcess(id);
  shutdownTimer = setTimeout(() => {
    for (const child of running.values()) {
      if (process.platform === 'win32' && child.pid) execFile('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], () => {});
      else { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }
    }
    process.exit(1);
  }, 5000);
  server.close(() => { serverClosed = true; finishShutdown(); });
}
server.listen(Number(process.env.PORT || 4317), '127.0.0.1', () => console.log(`Local Dev Launchpad → http://127.0.0.1:${server.address().port}`));
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
