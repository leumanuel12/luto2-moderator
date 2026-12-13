// Luto2 moderator tool. A public page: it holds only the project's
// publishable key, and every moderator power is checked by the server
// (supabase/migrations/*_moderators.sql, *_comment_reports_and_notifications.sql
// *_cook_blocks_and_reports.sql and the moderate-recipe function). It lists
// recipe, comment or cook reports.
// All recipe, report and account text is written with textContent, never
// as HTML. "Assign mods" is shown only to the admin (private.admins), and the
// server refuses its functions to everyone else.

const SUPABASE_URL = 'https://ornggpcmwqjkabcqdolp.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_oiSuhYL1N8zjgsGPnRUOZg_ZNcVaedm';
const PHOTO_LINK_SECONDS = 300;

// The session lives only as long as this browser tab.
const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: { storage: window.sessionStorage, persistSession: true, autoRefreshToken: true },
});

const reasonLabels = {
  spam: 'Spam or advertising',
  offensive: 'Offensive, hateful or sexual',
  unsafe: 'Unsafe food or health advice',
  copyright: 'Copied without permission',
  other: 'Something else',
};

const errorMessages = {
  invalid_credentials: 'Wrong username, email or password.',
  rate_limited: 'Too many attempts. Wait 15 minutes and try again.',
  email_not_confirmed: 'This account’s email address is not confirmed yet.',
  not_moderator: 'This account is not a moderator.',
  not_signed_in: 'Your session has ended. Sign in again.',
  report_not_open: 'That report was already resolved. The list has been refreshed.',
  invalid_response: 'Choose a response and keep the explanation within 1,000 characters.',
  protected_account: 'You cannot ban yourself or a moderator/admin account.',
  already_banned: 'This cook is already banned. Open Ban Petition to review the case.',
  petition_unavailable: 'This case is no longer available for that action. Refresh the queue.',
  invalid_petition: 'Provide between 20 and 5,000 characters for the petition.',
  delete_failed: 'Account deletion did not finish. The ban remains in force; retry from Ban Petition.',
  recipe_not_found: 'That recipe no longer exists. The list has been refreshed.',
  comment_not_found: 'That comment no longer exists. The list has been refreshed.',
  cook_not_found: 'That cook’s account no longer exists. The list has been refreshed.',
  comments_unavailable: 'These reports are not set up on this Supabase project yet.',
  remove_failed: 'The recipe could not be deleted. Nothing was removed from the list; try again.',
  network: 'Could not reach Luto2. Check the connection and try again.',
  not_admin: 'Only the admin can assign moderators.',
  target_is_admin: 'The admin is always a moderator and cannot be unassigned.',
  account_not_found: 'That account no longer exists. The list has been refreshed.',
};

const ACCOUNT_LIMIT = 100;

const $ = (id) => document.getElementById(id);
const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const formatDate = (iso) => (iso ? when.format(new Date(iso)) : '');

let currentStatus = 'open';
// 'recipes', 'comments' or 'cooks': which kind of report the queue lists.
let currentKind = 'recipes';
let reportRequest = 0;
const panelRequests = new WeakMap();
const panelCache = new WeakMap();
const CACHE_MS = 30_000;
let popupTicket = null;
let busy = false;

function say(message, tone = '') {
  const status = $('status');
  status.textContent = message;
  status.className = `status ${tone}`;
}

let successTimer;
function responseSent(message) {
  say(message, 'ok');
  clearTimeout(successTimer);
  $('success-toast').textContent = message;
  successTimer = setTimeout(() => { $('success-toast').textContent = ''; }, 6000);
}

function messageFor(code) {
  return errorMessages[code] ?? 'Something went wrong. Try again.';
}

// A short code from a database or function error.
async function errorCode(error) {
  if (!error) return '';
  if (error.context instanceof Response) {
    try {
      const body = await error.context.json();
      if (typeof body?.error === 'string') return body.error;
    } catch {
      // Not JSON; fall through.
    }
  }
  if (error.name === 'FunctionsFetchError' || error.message === 'Failed to fetch') return 'network';
  // PostgREST: the function does not exist on this project (no migration yet).
  if (error.code === 'PGRST202') return 'comments_unavailable';
  if (error.code === 'invalid_credentials') return 'invalid_credentials';
  if (error.status === 429) return 'rate_limited';
  return error.message ?? 'unknown';
}

// ---------------------------------------------------------------- sign in

async function signIn(identifier, password) {
  if (identifier.includes('@')) {
    const { error } = await db.auth.signInWithPassword({ email: identifier, password });
    if (error) return errorCode(error);
  } else {
    const { data, error } = await db.functions.invoke('username-login', {
      body: { username: identifier.toLowerCase(), password },
    });
    if (error) return errorCode(error);
    const { error: sessionError } = await db.auth.setSession({
      access_token: data.access_token,
      refresh_token: data.refresh_token,
    });
    if (sessionError) return errorCode(sessionError);
  }
  return '';
}

// Ends only this tab's session; the account stays signed in elsewhere.
async function signOutHere() {
  await db.auth.signOut({ scope: 'local' });
}

async function isModerator() {
  const { data, error } = await db.rpc('is_moderator');
  return !error && data === true;
}

async function isAdmin() {
  const { data, error } = await db.rpc('is_admin');
  return !error && data === true;
}

function showLogin(message = '') {
  countsRequest++;
  closeTicketPopup();
  for (const panel of document.querySelectorAll('.dashboard-panel')) {
    panelRequests.set(panel, (panelRequests.get(panel) ?? 0) + 1);
    panelCache.delete(panel);
    clearTimeout(panelStates.get(panel)?.searchTimer);
    panelStates.delete(panel);
    panel.querySelector('.panel-search').value = '';
    const pagerStatus = panel.querySelector('.pager-status');
    if (pagerStatus) pagerStatus.textContent = '';
    if (panel.querySelector('.panel-tabs')) panel.dataset.kind = 'recipes';
    for (const category of dashboardKinds) showCategoryCount(panel, category.kind, null);
    for (const tab of panel.querySelectorAll('.panel-tab')) {
      tab.setAttribute('aria-selected', String(tab.dataset.kind === 'recipes'));
    }
  }
  closeMods();
  $('assign-mods').hidden = true;
  $('queue').hidden = true;
  $('account').hidden = true;
  $('login').hidden = false;
  $('login-error').textContent = message;
  $('password').value = '';
  $('groups').replaceChildren();
  for (const panel of document.querySelectorAll('.dashboard-panel')) {
    panel.querySelector('.panel-list').replaceChildren();
  }
}

async function showQueue(session) {
  const { data: profile } = await db
    .from('profiles')
    .select('username')
    .eq('id', session.user.id)
    .maybeSingle();
  $('who').textContent = profile ? `@${profile.username}` : session.user.email ?? '';
  $('login').hidden = true;
  $('account').hidden = false;
  $('queue').hidden = false;
  $('assign-mods').hidden = !(await isAdmin());
  await loadDashboard();
}

$('login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (busy) return;
  busy = true;
  $('sign-in').disabled = true;
  $('login-error').textContent = '';
  say('Signing in…');
  const code = await signIn($('identifier').value.trim(), $('password').value);
  $('password').value = '';
  if (code) {
    say('');
    $('login-error').textContent = messageFor(code);
  } else if (!(await isModerator())) {
    await signOutHere();
    say('');
    $('login-error').textContent = messageFor('not_moderator');
  } else {
    say('');
    const { data } = await db.auth.getSession();
    await showQueue(data.session);
  }
  $('sign-in').disabled = false;
  busy = false;
});

$('show-password').addEventListener('change', (event) => {
  $('password').type = event.target.checked ? 'text' : 'password';
});

$('sign-out').addEventListener('click', async () => {
  await signOutHere();
  say('Signed out.');
  showLogin();
});

db.auth.onAuthStateChange((event) => {
  if (event === 'SIGNED_OUT') showLogin();
});

// --------------------------------------------------------------- dashboard

function closeTicketPopup() {
  const dialog = $('ticket-popup');
  if (dialog.open) dialog.close();
  restoreTicketPopup();
}

function restoreTicketPopup() {
  if (!popupTicket) return;
  const { node, placeholder } = popupTicket;
  node.querySelector('.group').open = false;
  placeholder.replaceWith(node);
  popupTicket = null;
}

function openTicketPopup(button) {
  const node = button.closest('.ticket-row');
  const panel = node.closest('.dashboard-panel');
  if (!panel) return;
  closeTicketPopup();
  const placeholder = document.createComment('Ticket popup position');
  node.replaceWith(placeholder);
  popupTicket = { node, placeholder, panel };
  currentStatus = panel.dataset.panel;
  currentKind = node.dataset.kind || panel.dataset.panel;
  $('ticket-popup').setAttribute('aria-label', `Ticket details: ${node.querySelector('.title').textContent}`);
  $('ticket-popup-content').append(node);
  node.querySelector('.group').open = true;
  $('ticket-popup').showModal();
}

$('ticket-popup').addEventListener('close', restoreTicketPopup);
$('ticket-popup-close').addEventListener('click', closeTicketPopup);
$('ticket-popup-content').addEventListener('click', () => {
  if (!popupTicket) return;
  currentStatus = popupTicket.panel.dataset.panel;
  currentKind = popupTicket.node.dataset.kind || currentStatus;
}, { capture: true });

const dashboardKinds = [
  { kind: 'recipes', rpc: 'moderator_reports_page', owner: 'recipe_owner_id', history: 'recipe' },
  { kind: 'comments', rpc: 'moderator_comment_reports_page', owner: 'comment_author_id', history: 'comment' },
  { kind: 'cooks', rpc: 'moderator_cook_reports_page', owner: 'cook_id', history: 'cook' },
];
// Buckets show whole cases, 25 per page. The server orders them: New Cases and
// Ban Petitions oldest first, the other buckets newest first.
const PAGE_SIZE = 25;
const SEARCH_DELAY_MS = 300;
let countsRequest = 0;
// Per bucket: its search text, and the page shown for each category tab.
const panelStates = new WeakMap();

function panelState(panel) {
  let state = panelStates.get(panel);
  if (!state) {
    state = { search: '', pages: new Map(), searchTimer: undefined };
    panelStates.set(panel, state);
  }
  return state;
}

function panelKind(panel) {
  return panel.dataset.kind || panel.dataset.panel;
}
// Older browsers without named details still keep one ticket open per bucket.
if (!Object.hasOwn(window.HTMLDetailsElement.prototype, 'name')) {
  document.addEventListener('toggle', (event) => {
    const details = event.target;
    if (!(details instanceof window.HTMLDetailsElement) || !details.open) return;
    const name = details.getAttribute('name');
    if (!name) return;
    for (const other of document.querySelectorAll(`details[name="${CSS.escape(name)}"]`)) {
      if (other !== details) other.open = false;
    }
  }, { capture: true });
}

function dashboardGroups(kind, rows) {
  if (kind === 'recipes') return groupByRecipe(rows).map(renderGroup);
  const groups = new Map();
  for (const row of rows) {
    const key = kind === 'comments' ? commentKey(row) : cookKey(row);
    if (!groups.has(key)) groups.set(key, { [kind === 'comments' ? 'comment' : 'cook']: row, reports: [] });
    groups.get(key).reports.push(row);
  }
  return [...groups.values()].map(kind === 'comments' ? renderCommentGroup : renderCookGroup);
}

function ticketRow(details) {
  const row = el('div', null, 'ticket-row');
  row.dataset.kind = details.dataset.kind || '';
  const button = el('button', '↗', 'ticket-popout');
  button.type = 'button';
  button.setAttribute('aria-label', `Open ${details.querySelector('.title').textContent} in popup`);
  row.append(details, button);
  return row;
}

// The list holds only the selected tab's page, so this just explains an empty list.
function showPanelEmpty(panel) {
  panel.querySelector('.panel-empty')?.remove();
  if (panel.querySelector('.panel-list > .ticket-row')) return;
  const loading = panel.dataset.loadingKind === panelKind(panel);
  const message = loading ? 'Loading cases…' : panelState(panel).search ? 'No matching cases.' : 'No cases here.';
  panel.querySelector('.panel-list').append(el('p', message, 'panel-empty'));
}

// Page controls under each bucket: ‹ Prev · Page 2 of 5 · 117 cases · Next ›.
function addPager(panel) {
  const pager = el('nav', null, 'panel-pager');
  pager.setAttribute('aria-label', `${panel.querySelector('h3').textContent} pages`);
  const previous = el('button', '‹ Prev', 'pager-button');
  previous.type = 'button';
  previous.dataset.step = '-1';
  previous.setAttribute('aria-label', 'Previous page');
  const status = el('span', '', 'pager-status');
  status.setAttribute('aria-live', 'polite');
  const next = el('button', 'Next ›', 'pager-button');
  next.type = 'button';
  next.dataset.step = '1';
  next.setAttribute('aria-label', 'Next page');
  pager.append(previous, status, next);
  pager.addEventListener('click', (event) => {
    const button = event.target.closest('.pager-button');
    if (!button || button.disabled) return;
    const kind = panelKind(panel);
    const pages = panelState(panel).pages;
    pages.set(kind, Math.max(1, (pages.get(kind) ?? 1) + Number(button.dataset.step)));
    void loadDashboardPanel(panel, false, true);
  });
  panel.querySelector('.panel-list').after(pager);
  updatePager(panel, null);
}

// payload is null while a page loads, which disables both buttons.
function updatePager(panel, payload) {
  const pager = panel.querySelector('.panel-pager');
  const [previous, status, next] = pager.children;
  if (!payload) {
    previous.disabled = true;
    next.disabled = true;
    return;
  }
  const pages = Math.max(1, Math.ceil(payload.total / PAGE_SIZE));
  const searching = Boolean(panelState(panel).search);
  const cases = `${payload.total.toLocaleString()} ${searching ? 'matching ' : ''}case${payload.total === 1 ? '' : 's'}`;
  // One page needs no page number or buttons, just the count.
  status.textContent = pages > 1 ? `Page ${payload.page} of ${pages} · ${cases}` : cases;
  previous.hidden = pages <= 1;
  next.hidden = pages <= 1;
  previous.disabled = payload.page <= 1;
  next.disabled = payload.page >= pages;
}

function categoryCache(panel) {
  let cache = panelCache.get(panel);
  if (!cache) {
    cache = new Map();
    panelCache.set(panel, cache);
  }
  return cache;
}

function showCategoryCount(panel, kind, count) {
  const tab = panel.querySelector(`.panel-tab[data-kind="${kind}"]`);
  if (tab) tab.textContent = `${kind[0].toUpperCase()}${kind.slice(1)}${count == null ? '' : ` (${count.toLocaleString()})`}`;
}

// Fetch only the nine distinct case totals; ticket details stay in the active tab.
async function loadDashboardCounts() {
  const request = ++countsRequest;
  const { data, error } = await db.rpc('moderator_report_counts');
  if (request !== countsRequest) return;
  if (error) {
    say('Case counts could not be loaded. Refresh to retry.', 'error');
    return;
  }
  for (const { status, kind, case_count } of data) {
    const panel = document.querySelector(`.dashboard-panel[data-panel="${status}"]`);
    if (panel) showCategoryCount(panel, kind, Number(case_count));
  }
}

// Show the selected tab's current page and search, from a fresh cache entry
// when there is one. invalidate drops the bucket's cache (refresh or action);
// toTop scrolls the list back up after a page change.
async function loadDashboardPanel(panel, invalidate = false, toTop = false) {
  const request = (panelRequests.get(panel) ?? 0) + 1;
  panelRequests.set(panel, request);
  const kind = panelKind(panel);
  const state = panelState(panel);
  const page = state.pages.get(kind) ?? 1;
  const cache = categoryCache(panel);
  if (invalidate) cache.clear();
  const list = panel.querySelector('.panel-list');
  const refresh = panel.querySelector('.panel-refresh');
  const cached = cache.get(cacheKey(kind, page, state.search));
  if (cached && Date.now() - cached.fetchedAt < CACHE_MS) {
    renderDashboardPanel(panel, kind, cached, toTop);
    return;
  }
  if (popupTicket?.panel === panel) closeTicketPopup();
  list.replaceChildren();
  refresh.disabled = true;
  updatePager(panel, null);
  panel.dataset.loadingKind = kind;
  list.setAttribute('aria-busy', 'true');
  showPanelEmpty(panel);
  let loaded = null;
  try {
    loaded = await fetchDashboardPanel(panel, kind, page, state.search, request);
  } finally {
    if (request === panelRequests.get(panel)) {
      delete panel.dataset.loadingKind;
      refresh.disabled = false;
      list.removeAttribute('aria-busy');
      if (loaded) {
        cache.set(cacheKey(kind, loaded.page, state.search), loaded);
        renderDashboardPanel(panel, kind, loaded, toTop);
      } else {
        showPanelEmpty(panel);
      }
    }
  }
}

function cacheKey(kind, page, search) {
  return `${kind}|${page}|${search}`;
}

// One page from the server, with response history and violation counts
// attached. Returns null when the request failed or was overtaken.
async function fetchDashboardPanel(panel, kind, page, search, request) {
  const status = panel.dataset.panel;
  const isBanPanel = status === 'ban-petitions' || status === 'banned-users';
  const kindInfo = dashboardKinds.find((entry) => entry.kind === kind);
  const paging = { p_search: search, p_page: page, p_page_size: PAGE_SIZE };
  const result = isBanPanel
    ? await db.rpc('moderator_ban_cases_page', { p_archive: status === 'banned-users', ...paging })
    : await db.rpc(kindInfo.rpc, { p_status: status, ...paging });
  if (request !== panelRequests.get(panel)) return null;
  const error = result.error;
  if (error) {
    const code = await errorCode(error);
    if (code === 'not_moderator' || code === 'not_signed_in') {
      await signOutHere();
      showLogin(messageFor(code));
      return null;
    }
    say(messageFor(code), 'error');
    return null;
  }
  const total = Number(result.data.total_cases);
  const rows = result.data.rows;
  // An action or a narrower search can empty a later page: show the last page instead.
  const lastPage = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (!rows.length && page > lastPage) {
    panelState(panel).pages.set(kind, lastPage);
    return fetchDashboardPanel(panel, kind, lastPage, search, request);
  }

  const warnings = isBanPanel
    ? [await attachViolations(rows, 'original_cook_id')]
    : await Promise.all([attachResponses(kindInfo.history, rows), attachViolations(rows, kindInfo.owner)]);
  if (request !== panelRequests.get(panel)) return null;
  const shown = warnings.filter(Boolean);
  if (shown.length) say([...new Set(shown)].join(' '), 'error');
  return { fetchedAt: Date.now(), rows, total, page };
}

function renderDashboardPanel(panel, kind, payload, toTop) {
  const status = panel.dataset.panel;
  const isBanPanel = status === 'ban-petitions' || status === 'banned-users';
  const nodes = isBanPanel ? payload.rows.map(renderBanCase) : dashboardGroups(kind, payload.rows);
  for (const node of nodes) {
    if (!isBanPanel) node.dataset.kind = kind;
    node.setAttribute('name', `tickets-${status}`);
  }
  if (!isBanPanel) {
    currentStatus = status;
    currentKind = kind;
  }
  if (popupTicket?.panel === panel) closeTicketPopup();
  const list = panel.querySelector('.panel-list');
  list.replaceChildren(...nodes.map(ticketRow));
  if (toTop) list.scrollTop = 0;
  updatePager(panel, payload);
  showPanelEmpty(panel);
}

async function loadDashboard(invalidate = false) {
  say('Loading cases…');
  const panels = [...document.querySelectorAll('.dashboard-panel')];
  await Promise.all([loadDashboardCounts(), ...panels.map((panel) => loadDashboardPanel(panel, invalidate))]);
  if (!$('status').classList.contains('error')) say('');
}

for (const panel of document.querySelectorAll('.dashboard-panel')) {
  const tabs = panel.querySelector('.panel-tabs');
  if (tabs) {
    panel.dataset.kind = 'recipes';
    tabs.replaceChildren(...dashboardKinds.map(({ kind }) => {
      const tab = el('button', `${kind[0].toUpperCase()}${kind.slice(1)}`, 'panel-tab');
      tab.type = 'button';
      tab.role = 'tab';
      tab.dataset.kind = kind;
      tab.setAttribute('aria-selected', String((panel.dataset.kind || 'recipes') === kind));
      tab.addEventListener('click', () => {
        panel.dataset.kind = kind;
        for (const button of tabs.querySelectorAll('.panel-tab')) {
          button.setAttribute('aria-selected', String(button === tab));
        }
        void loadDashboardPanel(panel, false, true);
      });
      return tab;
    }));
  }
  addPager(panel);
  // Search runs on the server across the whole bucket, after a short pause in
  // typing, and starts every tab of this bucket again from page 1.
  panel.querySelector('.panel-search').addEventListener('input', (event) => {
    const state = panelState(panel);
    clearTimeout(state.searchTimer);
    state.searchTimer = setTimeout(() => {
      const search = event.target.value.trim();
      if (search === state.search) return;
      state.search = search;
      state.pages.clear();
      void loadDashboardPanel(panel, false, true);
    }, SEARCH_DELAY_MS);
  });
  panel.querySelector('.panel-refresh').addEventListener('click', async () => {
    await Promise.all([loadDashboardPanel(panel, true), loadDashboardCounts()]);
  });
  panel.addEventListener('click', () => {
    currentStatus = panel.dataset.panel;
    currentKind = panel.dataset.kind || panel.dataset.panel;
  }, { capture: true });
}
document.querySelectorAll('.panel-list').forEach((list) => {
  list.addEventListener('click', (event) => {
    const button = event.target.closest('.ticket-popout');
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    openTicketPopup(button);
  });
});

async function refreshReports() {
  await loadDashboard(true);
}

// ---------------------------------------------------------------- reports

// Audit history comes from a moderator-only endpoint, independently of the
// reporter's inbox so deleting a notification cannot erase the review record.
async function attachResponses(kind, reports) {
  const resolved = reports.filter((report) => report.status !== 'open');
  if (!resolved.length) return '';
  const { data, error } = await db.rpc('moderator_report_responses', {
    p_kind: kind, p_report_ids: resolved.map((report) => report.report_id),
  });
  if (error) {
    resolved.forEach((report) => { report.historyUnavailable = true; });
    return 'Reports loaded, but their investigation history could not be loaded. Please refresh to retry.';
  }
  const history = new Map(data.map((response) => [response.report_id, response]));
  resolved.forEach((report) => { report.resolution = history.get(report.report_id); });
  return '';
}

// Batch the whole visible queue, but count against all recorded actions on the
// server. A failed history request must never look like a clean record.
async function attachViolations(reports, ownerField) {
  const ids = [...new Set(reports.map((row) => row[ownerField]).filter(Boolean))];
  if (!ids.length) return '';
  const { data, error } = await db.rpc('moderator_violation_counts', { p_cook_ids: ids });
  if (error) {
    return 'Reports loaded, but violation counts could not be loaded. Refresh before judging the cook’s history.';
  }
  const counts = new Map(data.map((row) => [row.cook_id, row]));
  for (const report of reports) {
    report.violations = counts.get(report[ownerField]);
  }
  return '';
}

function appendViolations(node, row) {
  const history = el('section', null, 'violation-history');
  history.append(el('h3', 'Cook’s violation history'));
  const count = row.violations;
  if (!count) {
    history.append(el('p', 'Violation count unavailable. Refresh to retry; older deleted accounts may no longer be identifiable.', 'hint'));
  } else {
    history.append(el('p', `${count.total_violations} confirmed violation${Number(count.total_violations) === 1 ? '' : 's'} · ` +
      `${count.recipe_violations} recipe · ${count.comment_violations} comment · ${count.profile_violations} About Me`, 'details'));
    history.append(el('p', `${count.ban_cases} ban case${Number(count.ban_cases) === 1 ? '' : 's'} (including lifted bans)` +
      (count.last_violation_at ? ` · Latest violation ${formatDate(count.last_violation_at)}` : ''), 'meta'));
    history.append(el('p', 'Counts recorded moderator removals and reported About Me clearances across all queues. Open/dismissed reports and duplicate reporters add no violations. Bans are shown separately. Older actions may be missing if the cook’s identity was deleted before history tracking. Review case details and severity; serious violations can justify an immediate ban.', 'hint'));
  }
  node.querySelector('.counts').after(history);
}

function appendResolution(item, report, kind) {
  const resolution = report.resolution;
  const action = resolution?.action ?? (report.status === 'dismissed' ? 'dismissed'
    : kind === 'cook' ? 'clear_cook_about' : kind === 'comment' ? 'remove_comment' : 'remove_recipe');
  const actions = {
    dismissed: 'Report dismissed', remove_recipe: 'Recipe permanently deleted',
    remove_comment: 'Comment permanently deleted', clear_cook_about: 'About Me cleared (account retained)',
    ban_cook: 'Cook banned; profile and content hidden',
  };
  const history = el('div', null, 'resolution');
  history.append(el('strong', `Action: ${actions[action] ?? action}`));
  history.append(el('p', `Resolved ${formatDate(resolution?.resolved_at ?? report.resolved_at)}`, 'meta'));
  history.append(el('strong', 'Response sent to reporter'));
  history.append(el('p', resolution?.response_message || (report.historyUnavailable
    ? 'Could not load the response. Refresh to retry.' : 'No saved response is available for this older report.'),
    resolution?.response_message ? 'details' : 'hint'));
  item.append(history);
}

// A deleted recipe has no id left; its reports keep the title and cook, so
// those group them instead.
function groupKey(row) {
  return row.recipe_id ?? `gone:${row.recipe_owner_id ?? ''}:${row.recipe_title}`;
}

// Rows arrive newest first; group them by recipe in that order.
function groupByRecipe(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = groupKey(row);
    if (!groups.has(key)) groups.set(key, { recipe: row, reports: [] });
    groups.get(key).reports.push(row);
  }
  return [...groups.values()];
}

async function loadReports() {
  const request = ++reportRequest;
  const banQueue = currentKind === 'ban-petitions' || currentKind === 'banned-users';
  $('status-filters').hidden = banQueue;
  if (banQueue) return loadBanCases(request);
  if (currentKind === 'comments') return loadCommentReports(request);
  if (currentKind === 'cooks') return loadCookReports(request);
  say('Loading reports…');
  const { data, error } = await db.rpc('moderator_reports', { p_status: currentStatus, p_limit: 500 });
  if (request !== reportRequest) return;
  if (error) {
    const code = await errorCode(error);
    if (code === 'not_moderator') {
      await signOutHere();
      showLogin(messageFor(code));
      say('');
      return;
    }
    say(messageFor(code), 'error');
    return;
  }
  const historyError = await attachResponses('recipe', data);
  const violationError = await attachViolations(data, 'recipe_owner_id');
  if (request !== reportRequest) return;
  const groups = groupByRecipe(data);
  const recipes = groups.length;
  const noun = data.length === 1 ? 'report' : 'reports';
  $('summary').textContent =
    data.length === 0
      ? `No ${currentStatus} reports.`
      : `${data.length} ${currentStatus} ${noun} on ${recipes} recipe${recipes === 1 ? '' : 's'}` +
        (data.length >= 500 ? ' (showing the newest 500).' : '.');
  // Keep the row the moderator had open, if it is still listed.
  const wasOpen = document.querySelector('#groups details[open]')?.dataset.key;
  $('groups').replaceChildren(...groups.map(renderGroup));
  say([historyError, violationError].filter(Boolean).join(' '), historyError || violationError ? 'error' : '');
  const reopen = wasOpen && document.querySelector(`#groups details[data-key="${CSS.escape(wasOpen)}"]`);
  if (reopen) reopen.open = true;
}

// ------------------------------------------------------- comment reports

// A deleted comment has no id left; its reports keep the text, author and
// recipe, so those group them instead.
function commentKey(row) {
  return row.comment_id ?? `gone:${row.comment_author_id ?? ''}:${row.recipe_id ?? ''}:${row.comment_body}`;
}

async function loadCommentReports(request) {
  say('Loading comment reports…');
  const { data, error } = await db.rpc('moderator_comment_reports', { p_status: currentStatus, p_limit: 500 });
  if (request !== reportRequest) return;
  if (error) {
    const code = await errorCode(error);
    if (code === 'not_moderator') {
      await signOutHere();
      showLogin(messageFor(code));
      say('');
      return;
    }
    $('groups').replaceChildren();
    $('summary').textContent = '';
    say(messageFor(code), 'error');
    return;
  }
  const historyError = await attachResponses('comment', data);
  const violationError = await attachViolations(data, 'comment_author_id');
  if (request !== reportRequest) return;
  const groups = new Map();
  for (const row of data) {
    const key = commentKey(row);
    if (!groups.has(key)) groups.set(key, { comment: row, reports: [] });
    groups.get(key).reports.push(row);
  }
  const count = groups.size;
  const noun = data.length === 1 ? 'report' : 'reports';
  $('summary').textContent =
    data.length === 0
      ? `No ${currentStatus} comment reports.`
      : `${data.length} ${currentStatus} ${noun} on ${count} comment${count === 1 ? '' : 's'}` +
        (data.length >= 500 ? ' (showing the newest 500).' : '.');
  const wasOpen = document.querySelector('#groups details[open]')?.dataset.key;
  $('groups').replaceChildren(...[...groups.values()].map(renderCommentGroup));
  say([historyError, violationError].filter(Boolean).join(' '), historyError || violationError ? 'error' : '');
  const reopen = wasOpen && document.querySelector(`#groups details[data-key="${CSS.escape(wasOpen)}"]`);
  if (reopen) reopen.open = true;
}

function renderCommentGroup({ comment: row, reports }) {
  const node = $('group-template').content.firstElementChild.cloneNode(true);
  node.dataset.key = commentKey(row);
  appendViolations(node, row);
  node.querySelector('.title').textContent = `“${row.comment_body}”`;
  const author = row.author_username
    ? `by @${row.author_username} (${row.author_display_name})`
    : 'by a cook whose account was deleted';
  const newest = reports[0];
  node.querySelector('.byline').textContent =
    `${author} · on “${row.recipe_title}” · ` +
    (row.comment_exists ? '' : 'Comment deleted · ') +
    (currentStatus === 'open'
      ? `last reported ${formatDate(newest.reported_at)}`
      : `resolved ${formatDate(newest.resolved_at)}`);
  showRowTicket(node, 'C', reports);
  const shown = reports.length;
  node.querySelector('.badge').textContent = `${shown} ${currentStatus}`;
  node.querySelector('.badge').setAttribute('aria-label', `${shown} ${currentStatus} report${shown === 1 ? '' : 's'}`);
  node.querySelector('.counts').textContent = row.comment_exists
    ? `${row.open_reports} open of ${row.total_reports} report${row.total_reports === 1 ? '' : 's'} on this comment`
    : '';

  const box = document.createElement('div');
  box.append(el('p', row.comment_body, 'description'));
  box.append(
    el(
      'p',
      row.comment_exists
        ? `Posted ${formatDate(row.comment_posted_at)} on “${row.recipe_title}”`
        : 'The comment no longer exists. The report keeps its text.',
      row.comment_exists ? 'meta' : 'hint',
    ),
  );
  node.querySelector('.recipe').replaceChildren(box);

  const actions = node.querySelector('.group-actions');
  const open = reports.filter((r) => r.status === 'open');
  if (row.comment_exists && currentStatus === 'open') {
    const remove = el('button', 'Delete comment', 'danger');
    remove.type = 'button';
    remove.addEventListener('click', () => confirmDeleteComment(row));
    actions.append(remove);
  }
  if (open.length > 1) {
    const all = el('button', `Dismiss all ${open.length}`, 'dismiss');
    all.type = 'button';
    all.addEventListener('click', () => dismiss(open.map((r) => r.report_id)));
    actions.append(all);
  }

  const items = node.querySelector('.reports');
  for (const report of reports) {
    const item = el('li', null, 'report');
    const head = el('p', null, 'report-head');
    appendTicket(head, 'C', report);
    head.append(el('strong', reasonLabels[report.reason] ?? report.reason));
    head.append(
      el('span', ` · by @${report.reporter_username ?? 'deleted account'} · ${formatDate(report.reported_at)}`, 'meta'),
    );
    item.append(head);
    item.append(el('p', report.details || 'No details given.', report.details ? 'details' : 'hint'));
    if (report.status !== 'open') {
      appendResolution(item, report, 'comment');
    } else {
      const button = el('button', 'Dismiss', 'dismiss');
      button.type = 'button';
      button.addEventListener('click', () => dismiss([report.report_id]));
      item.append(button);
    }
    items.append(item);
  }
  return node;
}

function confirmDeleteComment(row) {
  const dialog = $('confirm-delete');
  const open = row.open_reports;
  $('confirm-title').textContent = 'Delete this comment?';
  $('confirm-action').textContent = 'Delete comment';
  $('confirm-body').textContent =
    `The comment by @${row.author_username ?? 'unknown'} on “${row.recipe_title}” will be deleted for everyone. ` +
    `Its ${open} open report${open === 1 ? '' : 's'} will be marked as removed.`;
  dialog.returnValue = '';
  dialog.onclose = () => {
    const choice = dialog.returnValue;
    dialog.returnValue = '';
    if (choice === 'delete') removeComment(row);
  };
  dialog.showModal();
}

async function removeComment(row) {
  const response = await requestResponse('comment', true);
  if (!response) return;
  if (busy) return;
  busy = true;
  say('Deleting the comment…');
  const { data, error } = await db.rpc('moderator_remove_comment_with_response', {
    p_comment_id: row.comment_id, ...response,
  });
  busy = false;
  if (error) {
    const code = await errorCode(error);
    if (code === 'not_moderator') {
      await signOutHere();
      showLogin(messageFor(code));
      say('');
      return;
    }
    await refreshReports();
    say(messageFor(code), 'error');
    return;
  }
  await refreshReports();
  responseSent(`Comment deleted. Response sent for ${data} report(s).`);
}

// ---------------------------------------------------------- cook reports

// A deleted account has no id left; its reports keep the name and About Me,
// so those group them instead.
function cookKey(row) {
  return row.cook_id ?? `gone:${row.reported_username}`;
}

async function loadCookReports(request) {
  say('Loading cook reports…');
  const { data, error } = await db.rpc('moderator_cook_reports', { p_status: currentStatus, p_limit: 500 });
  if (request !== reportRequest) return;
  if (error) {
    const code = await errorCode(error);
    if (code === 'not_moderator') {
      await signOutHere();
      showLogin(messageFor(code));
      say('');
      return;
    }
    $('groups').replaceChildren();
    $('summary').textContent = '';
    say(messageFor(code), 'error');
    return;
  }
  const historyError = await attachResponses('cook', data);
  const violationError = await attachViolations(data, 'cook_id');
  if (request !== reportRequest) return;
  const groups = new Map();
  for (const row of data) {
    const key = cookKey(row);
    if (!groups.has(key)) groups.set(key, { cook: row, reports: [] });
    groups.get(key).reports.push(row);
  }
  const count = groups.size;
  const noun = data.length === 1 ? 'report' : 'reports';
  $('summary').textContent =
    data.length === 0
      ? `No ${currentStatus} cook reports.`
      : `${data.length} ${currentStatus} ${noun} on ${count} cook${count === 1 ? '' : 's'}` +
        (data.length >= 500 ? ' (showing the newest 500).' : '.');
  const wasOpen = document.querySelector('#groups details[open]')?.dataset.key;
  $('groups').replaceChildren(...[...groups.values()].map(renderCookGroup));
  say([historyError, violationError].filter(Boolean).join(' '), historyError || violationError ? 'error' : '');
  const reopen = wasOpen && document.querySelector(`#groups details[data-key="${CSS.escape(wasOpen)}"]`);
  if (reopen) reopen.open = true;
}

function renderCookGroup({ cook: row, reports }) {
  const node = $('group-template').content.firstElementChild.cloneNode(true);
  node.dataset.key = cookKey(row);
  appendViolations(node, row);
  const name = row.cook_exists ? row.display_name : row.reported_display_name;
  const username = row.cook_exists ? row.username : row.reported_username;
  node.querySelector('.title').textContent = `${name} (@${username})`;
  const newest = reports[0];
  node.querySelector('.byline').textContent =
    (row.cook_exists ? `joined ${formatDate(row.joined_at)} · ` : 'Account deleted · ') +
    (currentStatus === 'open'
      ? `last reported ${formatDate(newest.reported_at)}`
      : `resolved ${formatDate(newest.resolved_at)}`);
  showRowTicket(node, 'K', reports);
  const shown = reports.length;
  node.querySelector('.badge').textContent = `${shown} ${currentStatus}`;
  node.querySelector('.badge').setAttribute('aria-label', `${shown} ${currentStatus} report${shown === 1 ? '' : 's'}`);
  node.querySelector('.counts').textContent = row.cook_exists
    ? `${row.open_reports} open of ${row.total_reports} report${row.total_reports === 1 ? '' : 's'} on this cook · ` +
      `${row.shared_recipes} shared recipe${row.shared_recipes === 1 ? '' : 's'}`
    : '';

  // The profile as it is now, and as it was when last reported if it changed.
  const box = document.createElement('div');
  if (row.cook_exists) {
    box.append(el('h3', 'About Me now'));
    box.append(el('p', row.about || 'Empty.', row.about ? 'description' : 'hint'));
  }
  const reportedChanged =
    !row.cook_exists ||
    row.reported_about !== row.about ||
    row.reported_display_name !== row.display_name ||
    row.reported_username !== row.username;
  if (reportedChanged) {
    box.append(el('h3', 'When reported'));
    box.append(el('p', `${row.reported_display_name} (@${row.reported_username})`, 'meta'));
    box.append(el('p', row.reported_about || 'About Me was empty.', row.reported_about ? 'description' : 'hint'));
  }
  box.append(
    el(
      'p',
      'Recipes and comments by this cook are moderated through their own reports.',
      'hint',
    ),
  );
  node.querySelector('.recipe').replaceChildren(box);

  const actions = node.querySelector('.group-actions');
  const open = reports.filter((r) => r.status === 'open');
  if (row.cook_exists && currentStatus === 'open') {
    const clear = el('button', 'Clear About Me', 'danger');
    clear.type = 'button';
    clear.addEventListener('click', () => confirmClearAbout(row));
    actions.append(clear);
    const ban = el('button', 'Ban this cook', 'danger');
    ban.type = 'button';
    ban.addEventListener('click', () => banCook(row));
    actions.append(ban);
  }
  if (open.length > 1) {
    const all = el('button', `Dismiss all ${open.length}`, 'dismiss');
    all.type = 'button';
    all.addEventListener('click', () => dismiss(open.map((r) => r.report_id)));
    actions.append(all);
  }

  const items = node.querySelector('.reports');
  for (const report of reports) {
    const item = el('li', null, 'report');
    const head = el('p', null, 'report-head');
    appendTicket(head, 'K', report);
    head.append(el('strong', reasonLabels[report.reason] ?? report.reason));
    head.append(
      el('span', ` · by @${report.reporter_username ?? 'deleted account'} · ${formatDate(report.reported_at)}`, 'meta'),
    );
    item.append(head);
    item.append(el('p', report.details || 'No details given.', report.details ? 'details' : 'hint'));
    if (report.status !== 'open') {
      appendResolution(item, report, 'cook');
    } else {
      const button = el('button', 'Dismiss', 'dismiss');
      button.type = 'button';
      button.addEventListener('click', () => dismiss([report.report_id]));
      item.append(button);
    }
    items.append(item);
  }
  return node;
}

function confirmClearAbout(row) {
  const dialog = $('confirm-delete');
  const open = row.open_reports;
  $('confirm-title').textContent = 'Clear this About Me?';
  $('confirm-action').textContent = 'Clear About Me';
  $('confirm-body').textContent =
    `@${row.username}’s About Me will be emptied. Their recipes, comments and account stay. ` +
    `Their ${open} open report${open === 1 ? '' : 's'} will be marked as resolved; the reports keep the text.`;
  dialog.returnValue = '';
  dialog.onclose = () => {
    const choice = dialog.returnValue;
    dialog.returnValue = '';
    if (choice === 'delete') clearAbout(row);
  };
  dialog.showModal();
}

async function clearAbout(row) {
  const response = await requestResponse('cook', true);
  if (!response) return;
  if (busy) return;
  busy = true;
  say('Clearing the About Me…');
  const { data, error } = await db.rpc('moderator_clear_cook_about_with_response', {
    p_cook_id: row.cook_id, ...response,
  });
  busy = false;
  if (error) {
    const code = await errorCode(error);
    if (code === 'not_moderator') {
      await signOutHere();
      showLogin(messageFor(code));
      say('');
      return;
    }
    await refreshReports();
    say(messageFor(code), 'error');
    return;
  }
  await refreshReports();
  responseSent(`About Me cleared. Response sent for ${data} report(s).`);
}

// Ticket labels match the inbox notices: R-1042, C-1043, K-1044 and B-0007.
function ticketLabel(prefix, number) {
  return number === undefined || number === null ? null : `${prefix}-${number}`;
}

function banCaseLabel(number) {
  return number === undefined || number === null ? null : `B-${String(number).padStart(4, '0')}`;
}

// Start a collapsed row's byline with its ticket: the case's first ticket, plus
// how many more it has ("R-1042 +2"), with every number in the tooltip.
function showRowTicket(node, prefix, reports) {
  const numbers = reports.map((report) => report.ticket_no).filter((number) => number != null).sort((a, b) => a - b);
  if (!numbers.length) return;
  const all = numbers.map((number) => ticketLabel(prefix, number));
  const label = el('span', all.length > 1 ? `${all[0]} +${all.length - 1}` : all[0], 'ticket');
  label.title = `Tickets: ${all.join(', ')}`;
  node.querySelector('.byline').prepend(label, ' · ');
}

function showRowCase(node, caseNo) {
  const label = banCaseLabel(caseNo);
  if (label) node.querySelector('.byline').prepend(el('span', label, 'ticket'), ' · ');
}

// Start a report line with its ticket number when the server sent one.
function appendTicket(head, prefix, report) {
  const label = ticketLabel(prefix, report.ticket_no);
  if (label) head.append(el('span', label, 'ticket'), el('span', ' · ', 'meta'));
}

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined && text !== null) node.textContent = String(text);
  if (className) node.className = className;
  return node;
}

function list(tag, items) {
  const node = document.createElement(tag);
  for (const item of items ?? []) node.append(el('li', item));
  return node;
}

function recipeState(row) {
  if (!row.recipe_id) return 'Recipe deleted';
  return row.published_at ? 'Shared' : 'Unshared by its cook (still stored)';
}

function renderRecipe(row) {
  const box = document.createElement('div');
  if (!row.recipe_id) {
    box.append(el('p', 'The recipe no longer exists. The report keeps its title and cook.', 'hint'));
    return box;
  }
  const photo = el('div', null, 'photo');
  photo.dataset.path = row.photo_path ?? '';
  photo.append(el('span', row.photo_path ? 'Loading photo…' : 'No photo', 'hint'));
  box.append(photo);

  const facts = el('p', null, 'meta');
  facts.textContent = [
    row.category,
    (row.meals ?? []).join(', '),
    `${row.minutes} min`,
    `serves ${row.servings}`,
    `last edited ${formatDate(row.updated_at)}`,
  ].join(' · ');
  box.append(el('p', row.description, 'description'), facts);
  if (row.allergens?.length) box.append(el('p', `Allergens: ${row.allergens.join(', ')}`, 'meta'));
  if (row.video_id) {
    const video = el('p', 'Video: ', 'meta');
    const link = el('a', `youtube.com/watch?v=${row.video_id}`);
    link.href = `https://www.youtube.com/watch?v=${encodeURIComponent(row.video_id)}`;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    video.append(link);
    box.append(video);
  }
  const columns = el('div', null, 'columns');
  const ingredients = el('section');
  ingredients.append(el('h5', 'Ingredients'), list('ul', row.ingredients));
  const steps = el('section');
  steps.append(el('h5', 'Steps'), list('ol', row.steps));
  columns.append(ingredients, steps);
  box.append(columns);
  return box;
}

function renderGroup({ recipe: row, reports }) {
  const node = $('group-template').content.firstElementChild.cloneNode(true);
  node.dataset.key = groupKey(row);
  appendViolations(node, row);
  node.querySelector('.title').textContent = row.title ?? row.recipe_title;
  const cook = row.owner_username
    ? `by @${row.owner_username} (${row.owner_display_name})`
    : 'by a cook whose account was deleted';
  const newest = reports[0];
  node.querySelector('.byline').textContent =
    `${cook} · ${recipeState(row)} · ` +
    (currentStatus === 'open'
      ? `last reported ${formatDate(newest.reported_at)}`
      : `resolved ${formatDate(newest.resolved_at)}`);
  showRowTicket(node, 'R', reports);
  const shown = reports.length;
  node.querySelector('.badge').textContent = `${shown} ${currentStatus}`;
  node.querySelector('.badge').setAttribute('aria-label', `${shown} ${currentStatus} report${shown === 1 ? '' : 's'}`);
  node.querySelector('.counts').textContent = row.recipe_id
    ? `${row.open_reports} open of ${row.total_reports} report${row.total_reports === 1 ? '' : 's'} on this recipe`
    : '';
  node.querySelector('.recipe').replaceChildren(renderRecipe(row));
  // Sign the photo link when the row opens, so it is fresh when looked at.
  node.addEventListener('toggle', () => {
    if (node.open) attachPhoto(node);
  });

  const actions = node.querySelector('.group-actions');
  const open = reports.filter((r) => r.status === 'open');
  if (row.recipe_id && currentStatus === 'open') {
    const remove = el('button', 'Delete recipe', 'danger');
    remove.type = 'button';
    remove.addEventListener('click', () => confirmDelete(row));
    actions.append(remove);
  }
  if (open.length > 1) {
    const all = el('button', `Dismiss all ${open.length}`, 'dismiss');
    all.type = 'button';
    all.addEventListener('click', () => dismiss(open.map((r) => r.report_id)));
    actions.append(all);
  }

  const items = node.querySelector('.reports');
  for (const report of reports) {
    const item = el('li', null, 'report');
    const head = el('p', null, 'report-head');
    appendTicket(head, 'R', report);
    head.append(el('strong', reasonLabels[report.reason] ?? report.reason));
    head.append(
      el(
        'span',
        ` · by @${report.reporter_username ?? 'deleted account'} · ${formatDate(report.reported_at)}`,
        'meta',
      ),
    );
    item.append(head);
    item.append(el('p', report.details || 'No details given.', report.details ? 'details' : 'hint'));
    if (report.status !== 'open') {
      appendResolution(item, report, 'recipe');
    } else {
      const button = el('button', 'Dismiss', 'dismiss');
      button.type = 'button';
      button.addEventListener('click', () => dismiss([report.report_id]));
      item.append(button);
    }
    items.append(item);
  }
  return node;
}

// Short-lived signed link: the bucket is private, and the server lets a
// moderator sign only photos of reported recipes. Signed again on each open,
// since an earlier link may have expired.
async function attachPhoto(group) {
  const box = group.querySelector('.photo[data-path]');
  const path = box?.dataset.path;
  if (!path) return;
  const { data } = await db.storage.from('recipe-photos').createSignedUrl(path, PHOTO_LINK_SECONDS);
  const link = data?.signedUrl;
  if (!link) {
    box.replaceChildren(el('span', 'Photo unavailable', 'hint'));
    return;
  }
  const img = document.createElement('img');
  img.alt = 'Recipe photo';
  img.src = link;
  img.decoding = 'async';
  img.addEventListener('error', () => {
    box.replaceChildren(el('span', 'Photo could not be loaded', 'hint'));
  });
  box.replaceChildren(img);
}

// ---------------------------------------------------------------- actions

// Collect feedback before resolving a report; the server delivers it atomically
// with the action. Native dialog cancellation never sends a response.
async function requestResponse(kind, removing, decision) {
  const dialog = $('report-response');
  if (dialog.open || busy) return null;
  const noun = kind === 'cook' ? 'profile' : kind;
  const decisionPresets = {
    ban: [['harassment', 'Harassment or abusive behavior.'], ['unsafe_content', 'Repeated unsafe or harmful content.'],
      ['spam', 'Repeated spam or misleading content.'], ['repeated_violations', 'Repeated violations of our community guidelines.']],
    lift: [['appeal_accepted', 'The explanation and evidence support restoring access.'],
      ['mistake_corrected', 'Further review found the ban was applied in error.'], ['insufficient_evidence', 'There is insufficient evidence to maintain the ban.']],
    permanent: [['appeal_rejected', 'The petition did not provide sufficient evidence to overturn the ban.'],
      ['serious_violation', 'The confirmed violation warrants permanent removal.'], ['repeated_violations', 'Repeated violations of our community guidelines.']],
  };
  const options = decisionPresets[decision] ?? (removing
    ? [
        ['policy_violation', `This ${noun} violated our community guidelines.`],
        ['inappropriate_content', `This ${noun} contained inappropriate content.`],
        ['spam', `This ${noun} contained spam or misleading content.`],
      ]
    : [
        ['no_violation', `We reviewed the ${noun} and found no guideline violation.`],
        ['insufficient_evidence', `We could not confirm a violation from the available information.`],
        ['duplicate', `This concern has already been reviewed.`],
      ]);
  $('response-code').replaceChildren(...options.map(([code, label]) => {
    const titles = {
      policy_violation: 'Guideline violation', inappropriate_content: 'Inappropriate content',
      spam: 'Spam or misleading content', no_violation: 'No guideline violation',
      insufficient_evidence: 'Insufficient evidence', duplicate: 'Already reviewed',
      harassment: 'Harassment or abuse', unsafe_content: 'Unsafe or harmful content', repeated_violations: 'Repeated violations',
      appeal_accepted: 'Petition accepted', mistake_corrected: 'Ban applied in error', appeal_rejected: 'Petition rejected', serious_violation: 'Serious violation',
    };
    const option = el('option', titles[code] ?? label);
    option.value = code;
    return option;
  }));
  const previewResponse = () => {
    $('response-preview').textContent = options.find(([code]) => code === $('response-code').value)?.[1] ?? '';
  };
  $('response-code').onchange = previewResponse;
  previewResponse();
  $('response-details').value = '';
  const action = decision === 'ban' ? 'Ban this cook' : decision === 'lift' ? 'Lift ban'
    : decision === 'permanent' ? 'Permanently delete account' : removing ? kind === 'cook' ? 'Clear About Me' : `Delete ${noun}` : 'Dismiss';
  $('response-title').textContent = `${action} and notify reporter`;
  $('response-summary').textContent = decision === 'ban'
    ? 'The cook and reporters will receive different notices explaining the ban. The cook can sign in only to view messages, submit a petition or delete their account.'
    : decision === 'lift' ? 'The cook will receive your explanation and regain account access.'
    : decision === 'permanent' ? 'This permanently deletes the account, recipes, comments and photos. Only the moderation case record remains. This cannot be undone.' : removing
    ? 'This response will be sent to each reporter whose open report is resolved by this action.'
    : 'This response will be sent for each selected report.';
  $('response-send').textContent = decision === 'permanent' ? action : `${action} and send response`;
  $('response-send').className = decision === 'ban' || decision === 'permanent' || removing
    ? 'danger' : decision === 'lift' ? '' : 'dismiss';
  dialog.returnValue = '';
  const result = new Promise((resolve) => {
    dialog.addEventListener('close', () => {
      resolve(dialog.returnValue === 'send' ? {
        p_response_code: $('response-code').value,
        p_response_details: $('response-details').value.trim(),
      } : null);
    }, { once: true });
  });
  dialog.showModal();
  return await result;
}

async function dismiss(reportIds) {
  if (busy) return;
  const kind = currentKind === 'comments' ? 'comment' : currentKind === 'cooks' ? 'cook' : 'recipe';
  const response = await requestResponse(kind, false);
  if (!response) return;
  busy = true;
  say(reportIds.length === 1 ? 'Dismissing the report…' : `Dismissing ${reportIds.length} reports…`);
  let failure = '';
  for (const id of reportIds) {
    const { error } = await db.rpc('moderator_resolve_report', {
      p_kind: kind, p_report_id: id, ...response,
    });
    if (error) {
      failure = await errorCode(error);
      break;
    }
  }
  busy = false;
  await refreshReports();
  if (failure) say(messageFor(failure), 'error');
  else responseSent(reportIds.length === 1 ? 'Report dismissed. Response sent.' : `${reportIds.length} reports dismissed. Responses sent.`);
}

function confirmDelete(row) {
  const dialog = $('confirm-delete');
  const open = row.open_reports;
  $('confirm-title').textContent = 'Delete this recipe?';
  $('confirm-action').textContent = 'Delete recipe';
  $('confirm-body').textContent =
    `“${row.title}” by @${row.owner_username ?? 'unknown'} will be deleted for everyone, ` +
    `with its photo, saves and save notifications. Its ${open} open report${open === 1 ? '' : 's'} ` +
    `will be marked as removed.`;
  dialog.returnValue = '';
  dialog.onclose = () => {
    const choice = dialog.returnValue;
    dialog.returnValue = '';
    if (choice === 'delete') removeRecipe(row);
  };
  dialog.showModal();
}

async function removeRecipe(row) {
  if (busy) return;
  const response = await requestResponse('recipe', true);
  if (!response) return;
  busy = true;
  say(`Deleting “${row.title}”…`);
  const { data, error } = await db.functions.invoke('moderate-recipe', {
    body: {
      recipe_id: row.recipe_id,
      response_code: response.p_response_code,
      response_details: response.p_response_details,
    },
  });
  busy = false;
  if (error) {
    const code = await errorCode(error);
    if (code === 'not_moderator' || code === 'not_signed_in') {
      await signOutHere();
      showLogin(messageFor(code));
      say('');
      return;
    }
    await refreshReports();
    say(messageFor(code), 'error');
    return;
  }
  await refreshReports();
  const photos = data.photos_removed === 1 ? '1 photo' : `${data.photos_removed} photos`;
  responseSent(`Recipe and ${photos} deleted. Response sent for ${data.reports_resolved} report(s).`);
}

async function banCook(row) {
  const response = await requestResponse('cook', true, 'ban');
  if (!response || busy) return;
  busy = true;
  const result = await db.rpc('moderator_ban_cook', { p_cook_id: row.cook_id, ...response });
  busy = false;
  await refreshReports();
  if (result.error) say(messageFor(await errorCode(result.error)), 'error');
  else responseSent('Cook banned. Notices sent. Case moved to Ban Petition.');
}

async function loadBanCases(request) {
  say('Loading ban cases…');
  const archived = currentKind === 'banned-users';
  const result = await db.rpc('moderator_ban_cases', { p_archive: archived });
  if (request !== reportRequest) return;
  if (result.error) { say(messageFor(await errorCode(result.error)), 'error'); return; }
  const violationError = await attachViolations(result.data, 'original_cook_id');
  if (request !== reportRequest) return;
  $('summary').textContent = archived ? 'Ban history, including permanently deleted accounts and lifted bans.' : 'Cases await a petition before a moderator decides whether to lift or make the ban permanent.';
  $('groups').replaceChildren(...result.data.map(renderBanCase));
  say(violationError || (result.data.length ? '' : 'No ban cases here.'), violationError ? 'error' : '');
}

function renderBanCase(row) {
  const node = $('group-template').content.firstElementChild.cloneNode(true);
  node.dataset.key = row.id;
  appendViolations(node, row);
  node.querySelector('.title').textContent = `${row.display_name} (@${row.username})`;
  const statuses = { pending: 'Awaiting petition', appealed: 'Petition received', deleting: 'Deletion in progress', permanent: 'Account deleted', lifted: 'Ban lifted' };
  node.querySelector('.byline').textContent = `${statuses[row.status] ?? row.status} · banned ${formatDate(row.created_at)}`;
  showRowCase(node, row.case_no);
  node.querySelector('.counts').textContent = `Case ${banCaseLabel(row.case_no) ?? row.id}`;
  node.querySelector('.badge').textContent = statuses[row.status] ?? row.status;
  const content = node.querySelector('.recipe');
  content.append(el('h3', 'Ban notice'), el('p', row.ban_message, 'details'));
  if (row.petition) content.append(el('h3', 'Petition'), el('p', row.petition, 'details'),
    el('p', `Received ${formatDate(row.petition_at)} · ${row.petition_channel}`, 'meta'));
  if (row.decision_message) content.append(el('h3', 'Decision'), el('p', row.decision_message, 'details'));
  const actions = node.querySelector('.group-actions');
  if (row.status === 'pending' && row.cook_id) {
    const label = el('label', 'Record a petition received by email');
    const text = document.createElement('textarea');
    text.maxLength = 5000;
    text.rows = 4;
    label.append(text);
    const record = el('button', 'Record emailed petition', 'secondary');
    record.type = 'button';
    record.addEventListener('click', async () => {
      if (busy) return;
      if (text.value.trim().length < 20) { say('Please record at least 20 characters of the emailed petition.', 'error'); return; }
      busy = true;
      const result = await db.rpc('moderator_record_ban_petition', { p_case_id: row.id, p_petition: text.value });
      busy = false;
      await refreshReports();
      if (result.error) say(messageFor(await errorCode(result.error)), 'error');
      else responseSent('Emailed petition recorded.');
    });
    actions.append(label, record);
  }
  if (row.status === 'appealed') {
    const lift = el('button', 'Lift Ban', 'secondary');
    lift.type = 'button';
    lift.addEventListener('click', () => decideBan(row, 'lift'));
    actions.append(lift);
  }
  if (row.status === 'appealed' || row.status === 'deleting') {
    const permanent = el('button', row.status === 'deleting' ? 'Retry Permanent Ban' : 'Permanent Ban', 'danger');
    permanent.type = 'button';
    permanent.addEventListener('click', () => {
      const dialog = $('confirm-delete');
      $('confirm-title').textContent = 'Permanently delete this account?';
      $('confirm-body').textContent = `@${row.username} and all their account data will be permanently deleted. The ban case remains for record keeping. This cannot be undone.`;
      $('confirm-action').textContent = 'Continue to permanent ban';
      dialog.returnValue = '';
      dialog.onclose = () => { if (dialog.returnValue === 'delete') void decideBan(row, 'permanent'); };
      dialog.showModal();
    });
    actions.append(permanent);
  }
  const reports = node.querySelector('.reports');
  for (const report of row.reports ?? []) {
    const item = el('li', null, 'report');
    item.append(el('strong', reasonLabels[report.reason] ?? report.reason), el('p', report.details, 'details'),
      el('p', `Reported ${formatDate(report.reported_at)} · ${ticketLabel('K', report.ticket_no) ?? report.report_id}`, 'meta'));
    reports.append(item);
  }
  return node;
}

async function decideBan(row, decision) {
  const response = await requestResponse('cook', true, decision);
  if (!response || busy) return;
  busy = true;
  const result = decision === 'lift'
    ? await db.rpc('moderator_lift_ban', { p_case_id: row.id, ...response })
    : await db.functions.invoke('moderate-cook', { body: { case_id: row.id,
        response_code: response.p_response_code, response_details: response.p_response_details } });
  busy = false;
  await refreshReports();
  if (result.error) say(messageFor(await errorCode(result.error)), 'error');
  else responseSent(decision === 'lift' ? 'Ban lifted. Explanation sent to the cook.' : 'Account permanently deleted. Case retained in Ban Status.');
}

for (const radio of document.querySelectorAll('input[name="status"]')) {
  radio.addEventListener('change', () => {
    currentStatus = radio.value;
    loadReports();
  });
}
for (const radio of document.querySelectorAll('input[name="kind"]')) {
  radio.addEventListener('change', () => {
    currentKind = radio.value;
    $('groups').replaceChildren();
    loadReports();
  });
}
$('refresh').addEventListener('click', () => loadReports());

// ------------------------------------------------------------ assign mods

let accountsRequest = 0;
let searchTimer;
let modsBusy = false;

function modsSay(message, tone = '') {
  const status = $('mods-status');
  status.textContent = message;
  status.className = tone ? `status ${tone}` : 'meta';
}

function closeMods() {
  clearTimeout(searchTimer);
  for (const id of ['confirm-mod', 'mods-dialog']) {
    const dialog = $(id);
    if (dialog.open) dialog.close();
  }
}

// The admin lost the role, or the session ended: leave the popup and hide
// the button, or sign out if this account is no longer a moderator either.
async function handleAdminError(code) {
  if (code === 'not_admin') {
    closeMods();
    $('assign-mods').hidden = true;
    say(messageFor(code), 'error');
    if (!(await isModerator())) {
      await signOutHere();
      showLogin(messageFor('not_moderator'));
      say('');
    }
    return true;
  }
  return false;
}

async function loadAccounts() {
  const request = ++accountsRequest;
  const search = $('mods-search').value.trim();
  modsSay(search ? 'Searching…' : 'Loading accounts…');
  const { data, error } = await db.rpc('admin_accounts', { p_search: search, p_limit: ACCOUNT_LIMIT });
  // A newer search was started while this one was on its way.
  if (request !== accountsRequest) return;
  if (error) {
    const code = await errorCode(error);
    if (!(await handleAdminError(code))) modsSay(messageFor(code), 'error');
    return;
  }
  $('accounts').replaceChildren(...data.map(renderAccount));
  const total = data[0]?.total_matches ?? 0;
  const noun = total === 1 ? 'account' : 'accounts';
  const mods = data.filter((row) => row.is_moderator).length;
  if (total === 0) {
    modsSay(search ? `No accounts match “${search}”.` : 'No accounts yet.');
  } else if (total > data.length) {
    modsSay(`Showing ${data.length} of ${total} ${noun}. Search to narrow the list.`);
  } else {
    const modNote = mods ? ` · ${mods} moderator${mods === 1 ? '' : 's'}` : '';
    modsSay(`${total} ${noun}${search ? ' found' : ''}${modNote}.`);
  }
}

function renderAccount(row) {
  const item = el('li', null, 'account-row');
  const info = el('div', null, 'account-info');
  info.append(el('span', row.display_name, 'name'));
  const since = row.is_moderator ? ` · moderator since ${formatDate(row.moderator_since)}` : '';
  info.append(el('span', `@${row.username} · joined ${formatDate(row.joined_at)}${since}`, 'meta'));
  item.append(info);
  if (row.is_admin) {
    item.append(el('span', 'Admin', 'badge admin'));
    return item;
  }
  if (row.is_moderator) item.append(el('span', 'Moderator', 'badge'));
  const button = el('button', row.is_moderator ? 'Unassign' : 'Assign', row.is_moderator ? 'secondary' : '');
  button.type = 'button';
  button.setAttribute('aria-label', `${row.is_moderator ? 'Unassign' : 'Assign'} @${row.username} as moderator`);
  button.addEventListener('click', () => confirmModerator(row, !row.is_moderator));
  item.append(button);
  return item;
}

function confirmModerator(row, assign) {
  const dialog = $('confirm-mod');
  $('confirm-mod-title').textContent = assign
    ? `Make @${row.username} a moderator?`
    : `Remove @${row.username} as a moderator?`;
  $('confirm-mod-body').textContent = assign
    ? `${row.display_name} will be able to sign in here, see every report and the reporters' usernames, dismiss reports and delete reported recipes.`
    : `${row.display_name} will no longer be able to use this page. If they have it open, they are signed out at their next action.`;
  const action = $('confirm-mod-action');
  action.textContent = assign ? 'Assign' : 'Unassign';
  action.className = assign ? '' : 'danger';
  dialog.returnValue = '';
  dialog.onclose = () => {
    const choice = dialog.returnValue;
    dialog.returnValue = '';
    if (choice === 'confirm') setModerator(row, assign);
  };
  dialog.showModal();
}

async function setModerator(row, assign) {
  if (modsBusy) return;
  modsBusy = true;
  modsSay(assign ? `Assigning @${row.username}…` : `Unassigning @${row.username}…`);
  const { error } = await db.rpc('admin_set_moderator', { p_user_id: row.user_id, p_moderator: assign });
  modsBusy = false;
  if (error) {
    const code = await errorCode(error);
    if (await handleAdminError(code)) return;
    await loadAccounts();
    modsSay(messageFor(code), 'error');
    return;
  }
  await loadAccounts();
  // The row's button was redrawn; put focus back where the admin was working.
  if ($('mods-dialog').open) $('mods-search').focus();
  modsSay(
    assign ? `@${row.username} is now a moderator.` : `@${row.username} is no longer a moderator.`,
    'ok',
  );
}

$('assign-mods').addEventListener('click', () => {
  $('mods-search').value = '';
  $('accounts').replaceChildren();
  $('mods-dialog').showModal();
  loadAccounts();
});
$('mods-search').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(loadAccounts, 250);
});

// ---------------------------------------------------------------- start

const { data: start } = await db.auth.getSession();
if (start.session && (await isModerator())) {
  await showQueue(start.session);
} else {
  if (start.session) await signOutHere();
  showLogin();
}
