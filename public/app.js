const $ = (selector) => document.querySelector(selector);
const grid = $('#project-grid'), template = $('#project-template');
const addDialog = $('#add-dialog'), logDialog = $('#log-dialog');
let projectRows = [];

async function request(url, options = {}) {
  const response = await fetch(url, { ...options, headers: { ...(options.body ? { 'content-type': 'application/json' } : {}), ...options.headers } });
  const value = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(value.error || `Request failed (${response.status}).`);
  return value;
}

function renderProjects() {
  $('#project-count').textContent = projectRows.length;
  $('#project-count-copy').textContent = `${projectRows.length} ${projectRows.length === 1 ? 'project' : 'projects'}`;
  if (!projectRows.length) {
    grid.innerHTML = '<div class="empty-workspace"><div><h3>Your bench is clear.</h3><p>Add a project folder with a package.json and a dev script. It stays on this device until you ask it to run.</p></div><span class="empty-mark" aria-hidden="true">⌘</span></div>';
    return;
  }
  grid.replaceChildren(...projectRows.map((project) => {
    const card = template.content.firstElementChild.cloneNode(true);
    card.dataset.project = project.id;
    card.dataset.running = String(project.running);
    card.querySelector('h3').textContent = project.name;
    card.querySelector('.project-path').textContent = project.path;
    card.querySelector('.project-path').title = project.path;
    card.querySelector('.run-status').title = project.running ? 'Running' : 'Stopped';
    card.querySelector('.start-button').disabled = project.running;
    card.querySelector('.stop-button').disabled = !project.running;
    const open = card.querySelector('.open-button'); open.hidden = !project.running || !project.port;
    card.querySelector('.port-label').textContent = project.running ? (project.port ? `:${project.port}` : 'STARTING…') : 'READY TO RUN';
    card.querySelector('.start-button').addEventListener('click', () => act(project.id, 'start'));
    card.querySelector('.stop-button').addEventListener('click', () => act(project.id, 'stop'));
    open.addEventListener('click', () => window.open(`http://localhost:${project.port}`, '_blank', 'noopener,noreferrer'));
    card.querySelector('.card-menu').addEventListener('click', () => showLogs(project));
    return card;
  }));
}

async function refresh() {
  try {
    [projectRows] = await Promise.all([request('/api/projects'), loadPorts()]);
    renderProjects();
  } catch (error) { grid.innerHTML = `<p class="no-ports">${escapeHtml(error.message)}</p>`; }
}
async function loadPorts() {
  const rows = await request('/api/ports');
  $('#port-count').textContent = rows.length;
  const container = $('#port-list');
  container.replaceChildren();
  if (!rows.length) { container.innerHTML = '<span class="no-ports">No common dev ports are listening. Start a project and check back.</span>'; return; }
  container.append(...rows.map((port) => {
    const chip = document.createElement('a'); chip.className = 'port-chip'; chip.href = `http://localhost:${port}`; chip.target = '_blank'; chip.rel = 'noreferrer';
    const number = document.createElement('b'); number.textContent = `:${port}`;
    const label = document.createElement('span'); label.textContent = 'LISTENING ↗'; chip.append(number, label); return chip;
  }));
}
function escapeHtml(value) { return value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]); }
async function act(id, verb) {
  try { await request(`/api/projects/${id}/${verb}`, { method: 'POST' }); await refresh(); }
  catch (error) { alert(error.message); }
}
async function showLogs(project) {
  $('#log-title').textContent = `${project.name} · output`;
  try { $('#log-output').textContent = (await request(`/api/projects/${project.id}/logs`)).text || 'No output yet. Start the project to see its terminal output.'; }
  catch (error) { $('#log-output').textContent = error.message; }
  logDialog.showModal();
}

$('#add-open').addEventListener('click', () => { $('#dialog-error').textContent = ''; addDialog.showModal(); $('#project-path').focus(); });
$('#add-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('#dialog-error').textContent = '';
  try { await request('/api/projects', { method: 'POST', body: JSON.stringify({ path: $('#project-path').value }) }); $('#project-path').value = ''; addDialog.close(); await refresh(); }
  catch (error) { $('#dialog-error').textContent = error.message; }
});
$('#refresh-ports').addEventListener('click', loadPorts);
$('#log-close').addEventListener('click', () => logDialog.close());
function tick() { $('#clock').textContent = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date()); }
tick(); setInterval(tick, 1000); refresh(); setInterval(refresh, 3000);
