import { api } from '../api.js';
import { $, $$, money, date, toast, openModal, confirmDialog, formToObject, emptyState, enableKanbanDnD, html, icon } from '../ui.js';
import { checkNumbers, numeric } from '../numberInput.js';
import { at, getAdminLocale } from '../i18n/admin.js';
import '../i18n/locales/projects.js';

const PROJECT_STATUS = { active: 'projects.status.active', completed: 'projects.status.completed', archived: 'projects.status.archived' };
const PROJECT_STATUSES = Object.keys(PROJECT_STATUS);
/** Label of the project status (unknown values stay unchanged). */
const projectStatus = (s) => (PROJECT_STATUS[s] ? at(PROJECT_STATUS[s]) : s);

/** Hours from minutes in the number notation of the interface language (without fixed decimal places). */
const hours = (minutes, maxDigits) =>
  (minutes / 60).toLocaleString(getAdminLocale() === 'en' ? 'en-GB' : 'de-DE', { maximumFractionDigits: maxDigits });

function projectModal(p, clients, onSaved) {
  const isEdit = !!p;
  openModal({
    title: at(isEdit ? 'projects.form.title_edit' : 'projects.form.title_new'),
    bodyHtml: html`
      <form>
        <div class="form-row">
          <div class="field"><label>${at('projects.form.name')}</label><input name="name" value="${p?.name}" required></div>
          <div class="field"><label>${at('common.field.client')}</label><select name="client_id"><option value="">${at('projects.form.none')}</option>${clients
            .map((c) => html`<option value="${c.id}" ${String(c.id) === String(p?.client_id) ? 'selected' : ''}>${c.name}</option>`)}</select></div>
        </div>
        <div class="form-row-3">
          <div class="field"><label>${at('projects.form.hourly_rate')}</label><input ${numeric(p?.hourly_rate ?? 0)} name="hourly_rate"></div>
          <div class="field"><label>${at('projects.form.budget')}</label><input ${numeric(p?.budget ?? 0)} name="budget"></div>
          <div class="field"><label>${at('common.field.status')}</label><select name="status">${PROJECT_STATUSES
            .map((s) => html`<option value="${s}" ${p?.status === s ? 'selected' : ''}>${projectStatus(s)}</option>`)}</select></div>
        </div>
        <div class="form-row">
          <div class="field"><label>${at('projects.form.start')}</label><input type="date" name="start_date" value="${(p?.start_date || '').slice(0, 10)}"></div>
          <div class="field"><label>${at('common.field.due_date')}</label><input type="date" name="due_date" value="${(p?.due_date || '').slice(0, 10)}"></div>
        </div>
        <div class="field"><label>${at('common.field.description')}</label><textarea name="description">${p?.description}</textarea></div>
      </form>`,
    footerHtml: html`<button class="btn" data-cancel>${at('common.action.cancel')}</button><button class="btn primary" data-save>${at(isEdit ? 'common.action.save' : 'projects.form.create')}</button>`,
    onMount({ el, body, close }) {
      el.querySelector('[data-cancel]').onclick = close;
      el.querySelector('[data-save]').onclick = async () => {
        if (!checkNumbers(body)) return;
        const data = formToObject(body.querySelector('form'));
        if (!data.name) return toast(at('projects.form.name_missing'), 'error');
        try {
          isEdit ? await api.put(`/projects/${p.id}`, data) : await api.post('/projects', data);
          toast(at('common.state.saved'), 'success');
          close();
          onSaved();
        } catch (e) {
          toast(e.message, 'error');
        }
      };
    },
  });
}

export async function renderProjects(container, ctx, id) {
  const cur = ctx.company.currency;
  if (id) return renderProjectDetail(container, ctx, id);

  const draw = async () => {
    container.innerHTML = html`<div class="empty"><span class="spinner"></span></div>`;
    const [projects, clients] = await Promise.all([api.get('/projects').then((r) => r.data), api.get('/clients').then((r) => r.data)]);
    container.innerHTML = html`
      <div class="toolbar"><div style="flex:1"></div><button class="btn primary" id="new-proj">${icon('plus')} ${at('projects.list.new')}</button></div>
      <div class="card"><div class="table-wrap"><table class="stack">
        <thead><tr><th>${at('projects.list.col.project')}</th><th>${at('common.field.client')}</th><th>${at('common.field.status')}</th><th class="num">${at('projects.list.col.hours')}</th><th class="num">${at('projects.list.col.unbilled')}</th><th></th></tr></thead>
        <tbody>${projects.length ? projects.map((p) => html`<tr class="row-link" data-href="#/projects/${p.id}">
          <td><strong>${p.name}</strong></td><td>${p.client_name || '–'}</td>
          <td><span class="badge ${p.status === 'active' ? 'sent' : 'neutral'}">${projectStatus(p.status)}</span></td>
          <td class="num">${hours(p.minutes, 1)} h</td>
          <td class="num">${money(p.unbilled, cur)}</td>
          <td class="right" data-stop><button class="btn ghost sm" data-edit="${p.id}">${icon('edit', at('common.action.edit'))}</button><button class="btn ghost sm" data-del="${p.id}">${icon('trash', at('common.action.delete'))}</button></td>
        </tr>`) : html`<tr><td colspan="6">${emptyState(at('projects.list.empty'), {
            illustration: 'project',
            valueProp: at('common.empty.value.projects'),
            actionHtml: html`<button class="btn primary" id="new-proj-empty">${icon('plus')} ${at('projects.list.new')}</button>`,
                      })}</td></tr>`}</tbody>
      </table></div></div>`;
    $('#new-proj', container).onclick = () => projectModal(null, clients, draw);
    $$('[data-edit]', container).forEach((b) => {
      b.onclick = () => projectModal(projects.find((p) => p.id === Number(b.dataset.edit)), clients, draw);
    });
    $$('[data-del]', container).forEach((b) => {
      b.onclick = async () => {
        if (await confirmDialog(at('projects.confirm.delete'))) {
          await api.del(`/projects/${b.dataset.del}`);
          toast(at('projects.toast.deleted'), 'success');
          draw();
        }
      };
    });
  };
  await draw();
}

const TASK_STATUS = { open: 'projects.task.status.open', in_progress: 'projects.task.status.in_progress', done: 'projects.task.status.done' };
const TASK_STATUSES = Object.keys(TASK_STATUS);
/** Label of the task status (unknown values stay unchanged). */
const taskStatus = (s) => (TASK_STATUS[s] ? at(TASK_STATUS[s]) : s);
const TASKS_VIEW_KEY = 'belegbaum.tasksView';
const BOARD_FILTER_KEY = 'belegbaum.taskBoardFilter';

/** Team members for the assignment (every member sees name and ID). */
const loadMembers = () => api.get('/companies/users').then((r) => r.data || []).catch(() => []);
const memberName = (m) => m.name || at('projects.task.member_fallback', { id: m.id });
const assigneeLabel = (t) => (t.assigned_user_id ? t.assigned_name || at('projects.task.member_fallback', { id: t.assigned_user_id }) : '');

/** Current view of the tasks; null = not loaded yet (also applies when localStorage is blocked). */
let tasksView = null;

/** Remembered view of the tasks ('board' | 'list'); localStorage may be missing/blocked. */
function loadTasksView() {
  if (tasksView) return tasksView;
  try {
    return localStorage.getItem(TASKS_VIEW_KEY) === 'list' ? 'list' : 'board';
  } catch (_) {
    return 'board';
  }
}

function saveTasksView(view) {
  tasksView = view;
  try {
    localStorage.setItem(TASKS_VIEW_KEY, view);
  } catch (_) {
    /* remembering is only a convenience */
  }
}

/**
 * Modal for creating (task = null) and editing a task.
 * `project` = null (overall board): select the project in the dialog (`projects`); `members` for "Zuständig".
 */
function taskModal(task, project, onSaved, { members = [], projects = [] } = {}) {
  const isEdit = !!task;
  const pickProject = !isEdit && !project;
  openModal({
    title: at(isEdit ? 'projects.task.title_edit' : 'projects.task.title_new'),
    bodyHtml: html`<form>
      <div class="field"><label>${at('projects.task.description')}</label><input name="description" value="${task?.description}" required></div>
      ${pickProject ? html`<div class="field"><label>${at('projects.task.project')}</label><select name="project_id"><option value=""></option>${projects.map((pr) => html`<option value="${pr.id}">${pr.name}</option>`)}</select></div>` : ''}
      <div class="field"><label>${at('projects.task.assignee')}</label><select name="assigned_user_id"><option value="">${at('projects.task.unassigned')}</option>${members.map(
        (m) => html`<option value="${m.id}" ${Number(task?.assigned_user_id) === m.id ? 'selected' : ''}>${memberName(m)}</option>`
      )}</select></div>
      <div class="form-row">
        <div class="field"><label>${at('projects.form.hourly_rate')}</label><input ${numeric(task ? task.hourly_rate : project ? project.hourly_rate : 0)} name="hourly_rate"></div>
        <div class="field"><label>${at('common.field.status')}</label><select name="status">${TASK_STATUSES
          .map((v) => html`<option value="${v}" ${(task?.status || 'open') === v ? 'selected' : ''}>${taskStatus(v)}</option>`)}</select></div>
      </div>
      <div class="field"><label><input type="checkbox" name="billable" value="1" style="width:auto" ${task && !task.billable ? '' : 'checked'}> ${at('projects.task.billable')}</label></div>
    </form>`,
    footerHtml: html`<button class="btn" data-cancel>${at('common.action.cancel')}</button><button class="btn primary" data-save>${at(isEdit ? 'common.action.save' : 'projects.form.create')}</button>`,
    onMount({ el, body, close }) {
      el.querySelector('[data-cancel]').onclick = close;
      el.querySelector('[data-save]').onclick = async () => {
        const form = body.querySelector('form');
        if (!checkNumbers(form)) return;
        const data = formToObject(form);
        if (!String(data.description || '').trim()) return toast(at('projects.task.description_missing'), 'error');
        const payload = {
          description: data.description,
          hourly_rate: data.hourly_rate,
          status: data.status,
          billable: !!form.elements.billable.checked,
          assigned_user_id: Number(data.assigned_user_id) || null,
        };
        const projectId = project ? project.id : Number(data.project_id);
        if (!isEdit && !projectId) return toast(at('projects.task.project_missing'), 'error');
        try {
          if (isEdit) await api.put(`/tasks/${task.id}`, payload);
          else await api.post('/tasks', { ...payload, project_id: projectId });
          toast(at(isEdit ? 'projects.task.toast_saved' : 'projects.task.toast_created'), 'success');
          close();
          onSaved();
        } catch (e) {
          toast(e.message, 'error');
        }
      };
    },
  });
}

/** HTML of the tasks as a list (table). */
function tasksListHtml(tasks, cur) {
  return html`<div class="table-wrap"><table class="stack stack-full"><thead><tr><th>${at('projects.task.col.task')}</th><th>${at('projects.task.assignee')}</th><th class="num">${at('projects.task.col.rate')}</th><th>${at('common.field.status')}</th><th></th></tr></thead>
    <tbody>${tasks.length
      ? tasks
          .map(
            (t) => html`<tr><td class="stack-title">${t.description}</td><td class="muted">${assigneeLabel(t) || '–'}</td><td class="num">${money(t.hourly_rate, cur)}</td><td>${taskStatus(t.status)}</td>
            <td class="right"><button class="btn ghost sm" data-timer="${t.id}" title="${at('projects.task.start_timer')}">${icon('play')}</button><button class="btn ghost sm" data-task-edit="${t.id}" title="${at('common.action.edit')}">${icon('edit', at('common.action.edit'))}</button><button class="btn ghost sm" data-task-del="${t.id}" title="${at('common.action.delete')}">${icon('trash', at('common.action.delete'))}</button></td></tr>`
          )
      : html`<tr><td colspan="5" class="muted">${at('projects.task.none')}</td></tr>`}</tbody>
    </table></div>`;
}

/** HTML of the tasks as a Kanban board (columns open / in progress / done); `showProject` in the overall board. */
function tasksBoardHtml(tasks, cur, { showProject = false } = {}) {
  return html`<div class="kb-board">${TASK_STATUSES
    .map((status) => {
      const col = tasks.filter((t) => t.status === status);
      return html`<div class="kb-col" data-kb-col data-status="${status}">
        <div class="kb-col-head"><span>${taskStatus(status)}</span><span class="kb-count">${col.length}</span></div>
        <div class="kb-list" data-kb-list>
          <div class="kb-empty">${at('projects.task.none')}</div>
          ${col
            .map(
              (t) => html`<div class="kb-card" data-kb-card data-id="${t.id}">
            ${showProject && t.project_id ? html`<div class="kb-card-meta"><a href="#/projects/${t.project_id}" data-stop>${t.project_name}</a></div>` : ''}
            <div class="kb-card-head"><div class="kb-card-title">${t.description}</div><button type="button" class="kb-handle" data-kb-handle aria-label="${at('projects.task.drag')}" title="${at('projects.task.drag')}">⠿</button></div>
            ${t.assigned_user_id ? html`<div class="kb-card-meta"><span>${assigneeLabel(t)}</span></div>` : ''}
            <div class="kb-card-meta"><span>${at(t.billable ? 'projects.task.rate' : 'projects.task.rate_nonbillable', { rate: money(t.hourly_rate, cur) })}</span>
              <span class="kb-card-actions"><button class="btn ghost sm" data-timer="${t.id}" title="${at('projects.task.start_timer')}">${icon('play')}</button><button class="btn ghost sm" data-task-edit="${t.id}" title="${at('common.action.edit')}">${icon('edit', at('common.action.edit'))}</button><button class="btn ghost sm" data-task-del="${t.id}" title="${at('common.action.delete')}">${icon('trash', at('common.action.delete'))}</button></span>
            </div>
          </div>`
            )}
        </div>
      </div>`;
    })}</div>`;
}

async function renderProjectDetail(container, ctx, id) {
  const cur = ctx.company.currency;
  const [p, members] = await Promise.all([api.get(`/projects/${id}`).then((r) => r.data), loadMembers()]);
  const minutes = p.time_entries.reduce((s, t) => s + t.minutes, 0);
  const unbilled = p.time_entries.filter((t) => t.billable && !t.invoiced_invoice_id).reduce((s, t) => s + (t.minutes * t.hourly_rate) / 60, 0);
  const view = loadTasksView();

  container.innerHTML = html`
    <a href="#/projects" class="muted">${icon('back')} ${at('projects.detail.back')}</a>
    <div class="flex-between mt-16">
      <h2 style="margin:0">${p.name}</h2>
      <div class="btn-group"><a class="btn" href="#/time">${at('projects.detail.track_time')}</a></div>
    </div>
    <div class="grid cols-3 mt-16">
      <div class="card kpi"><div class="label">${at('common.field.client')}</div><div class="value" style="font-size:16px">${p.client ? p.client.name : '–'}</div></div>
      <div class="card kpi accent"><div class="label">${at('projects.detail.kpi.time')}</div><div class="value">${hours(minutes, 1)} h</div></div>
      <div class="card kpi warning"><div class="label">${at('projects.detail.kpi.unbilled')}</div><div class="value">${money(unbilled, cur)}</div></div>
    </div>
    <div class="grid cols-2 mt-16">
      <div class="card card-pad" ${view === 'board' ? html`style="grid-column:1/-1"` : ''}>
        <div class="section-title"><h2>${at('projects.detail.tasks')}</h2>
          <div class="btn-group">
            <div class="pill-tabs" id="tasks-view"><button data-view="board" class="${view === 'board' ? 'active' : ''}">${at('projects.detail.view.board')}</button><button data-view="list" class="${view === 'list' ? 'active' : ''}">${at('projects.detail.view.list')}</button></div>
            <button class="btn sm" id="add-task">${icon('plus')} ${at('projects.detail.add_task')}</button>
          </div>
        </div>
        ${view === 'board' ? tasksBoardHtml(p.tasks, cur) : tasksListHtml(p.tasks, cur)}
      </div>
      <div class="card card-pad">
        <div class="section-title"><h2>${at('projects.detail.time_entries')}</h2></div>
        <div class="table-wrap"><table class="stack stack-full"><thead><tr><th>${at('common.field.date')}</th><th>${at('common.field.description')}</th><th class="num">${at('projects.detail.col.minutes')}</th><th>${at('common.field.status')}</th></tr></thead>
        <tbody>${p.time_entries.length ? p.time_entries.map((t) => html`<tr><td>${date(t.entry_date)}</td><td class="stack-title">${t.description}</td><td class="num">${t.minutes}</td><td>${t.invoiced_invoice_id ? html`<span class="badge paid">${at('projects.detail.entry.invoiced')}</span>` : t.billable ? html`<span class="badge neutral">${at('projects.detail.entry.open')}</span>` : html`<span class="badge draft">${at('projects.detail.entry.nonbillable')}</span>`}</td></tr>`) : html`<tr><td colspan="4" class="muted">${at('projects.detail.no_entries')}</td></tr>`}</tbody>
        </table></div>
      </div>
    </div>`;

  $$('[data-timer]', container).forEach((b) => {
    b.onclick = async () => {
      try {
        await api.post('/time/timer/start', { task_id: Number(b.dataset.timer), project_id: p.id });
        toast(at('projects.detail.toast_timer'), 'success');
        location.hash = '#/time';
      } catch (e) {
        toast(e.message, 'error');
      }
    };
  });

  const redraw = () => renderProjectDetail(container, ctx, id);

  $$('#tasks-view [data-view]', container).forEach((b) => {
    b.onclick = () => {
      saveTasksView(b.dataset.view);
      redraw();
    };
  });

  $('#add-task', container).onclick = () => taskModal(null, p, redraw, { members });

  $$('[data-task-edit]', container).forEach((b) => {
    b.onclick = () => taskModal(p.tasks.find((t) => t.id === Number(b.dataset.taskEdit)), p, redraw, { members });
  });

  $$('[data-task-del]', container).forEach((b) => {
    b.onclick = async () => {
      if (!(await confirmDialog(at('projects.task.confirm_delete')))) return;
      try {
        await api.del(`/tasks/${b.dataset.taskDel}`);
        toast(at('projects.task.toast_deleted'), 'success');
      } catch (e) {
        toast(e.message, 'error');
      }
      redraw();
    };
  });

  if (view === 'board') {
    enableKanbanDnD(container, async ({ status, ids, fromStatus, fromIds }) => {
      try {
        await api.put('/tasks/reorder', { project_id: p.id, status, ids });
        if (fromStatus && fromStatus !== status && fromIds.length) {
          await api.put('/tasks/reorder', { project_id: p.id, status: fromStatus, ids: fromIds });
        }
      } catch (e) {
        toast(e.message, 'error');
      }
      redraw();
    });
  }
}

/** Current filter of the overall board ('' = all, 'me', 'none' or user ID); null = not loaded yet. */
let boardFilter = null;

/** Remembered filter (localStorage may be missing/blocked – then only `boardFilter` applies). */
function loadBoardFilter() {
  try {
    return localStorage.getItem(BOARD_FILTER_KEY) || '';
  } catch (_) {
    return '';
  }
}

function saveBoardFilter(value) {
  try {
    localStorage.setItem(BOARD_FILTER_KEY, value);
  } catch (_) {
    /* remembering is only a convenience */
  }
}

/** `#/tasks`: tasks of all projects as a board, can be filtered by the person responsible. */
export async function renderTaskBoard(container, ctx) {
  const cur = ctx.company.currency;
  if (boardFilter === null) boardFilter = loadBoardFilter();
  const filter = boardFilter;
  const query = filter ? `?assigned=${encodeURIComponent(filter)}` : '';
  const [tasks, members, projects] = await Promise.all([
    api.get(`/tasks${query}`).then((r) => r.data),
    loadMembers(),
    api.get('/projects').then((r) => r.data),
  ]);
  const opt = (value, label) => html`<option value="${value}" ${filter === value ? 'selected' : ''}>${label}</option>`;

  container.innerHTML = html`
    <div class="section-title"><h2>${at('projects.board.title')}</h2>
      <div class="btn-group">
        <select id="board-filter">
          ${opt('', at('projects.board.filter.all'))}${opt('me', at('projects.board.filter.mine'))}${opt('none', at('projects.board.filter.unassigned'))}
          ${members.map((m) => opt(String(m.id), memberName(m)))}
        </select>
        ${projects.length ? html`<button class="btn sm" id="add-task">${icon('plus')} ${at('projects.detail.add_task')}</button>` : ''}
      </div>
    </div>
    ${projects.length ? tasksBoardHtml(tasks, cur, { showProject: true }) : emptyState(at('projects.board.no_projects'), {
            illustration: 'project',
            valueProp: at('common.empty.value.board'),
            actionHtml: html`<button class="btn primary" id="new-proj-board">${icon('plus')} ${at('projects.list.new')}</button>`,
          })}`;

  const redraw = () => renderTaskBoard(container, ctx);
  $('#board-filter', container).onchange = (e) => {
    boardFilter = /** @type {HTMLSelectElement} */ (e.target).value;
    saveBoardFilter(boardFilter);
    redraw();
  };
  const addBtn = $('#add-task', container);
  if (addBtn) addBtn.onclick = () => taskModal(null, null, redraw, { members, projects });

  $$('[data-task-edit]', container).forEach((b) => {
    b.onclick = () => {
      const t = tasks.find((x) => x.id === Number(b.dataset.taskEdit));
      taskModal(t, { id: t.project_id, hourly_rate: t.hourly_rate }, redraw, { members });
    };
  });
  $$('[data-task-del]', container).forEach((b) => {
    b.onclick = async () => {
      if (!(await confirmDialog(at('projects.task.confirm_delete')))) return;
      try {
        await api.del(`/tasks/${b.dataset.taskDel}`);
        toast(at('projects.task.toast_deleted'), 'success');
      } catch (e) {
        toast(e.message, 'error');
      }
      redraw();
    };
  });
  $$('[data-timer]', container).forEach((b) => {
    b.onclick = async () => {
      const t = tasks.find((x) => x.id === Number(b.dataset.timer));
      try {
        await api.post('/time/timer/start', { task_id: t.id, project_id: t.project_id });
        toast(at('projects.detail.toast_timer'), 'success');
        location.hash = '#/time';
      } catch (e) {
        toast(e.message, 'error');
      }
    };
  });

  // Across projects only the change of column (status) counts; the project board maintains the order.
  enableKanbanDnD(container, async ({ id, status, fromStatus }) => {
    if (status === fromStatus) return redraw();
    try {
      await api.put(`/tasks/${id}`, { status });
    } catch (e) {
      toast(e.message, 'error');
    }
    redraw();
  });
}
