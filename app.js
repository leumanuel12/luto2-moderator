// Luto2 moderator tool. A public page: it holds only the project's
// publishable key, and every moderator power is checked by the server
// (supabase/migrations/*_moderators.sql and the moderate-recipe function).
// All recipe and report text is written with textContent, never as HTML.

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
  recipe_not_found: 'That recipe no longer exists. The list has been refreshed.',
  remove_failed: 'The recipe could not be deleted. Nothing was removed from the list; try again.',
  network: 'Could not reach Luto2. Check the connection and try again.',
};

const $ = (id) => document.getElementById(id);
const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const formatDate = (iso) => (iso ? when.format(new Date(iso)) : '');

let currentStatus = 'open';
let busy = false;

function say(message, tone = '') {
  const status = $('status');
  status.textContent = message;
  status.className = `status ${tone}`;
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

function showLogin(message = '') {
  $('queue').hidden = true;
  $('account').hidden = true;
  $('login').hidden = false;
  $('login-error').textContent = message;
  $('password').value = '';
  $('groups').replaceChildren();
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
  await loadReports();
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

// ---------------------------------------------------------------- reports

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
  say('Loading reports…');
  const { data, error } = await db.rpc('moderator_reports', { p_status: currentStatus, p_limit: 500 });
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
  say('');
  const reopen = wasOpen && document.querySelector(`#groups details[data-key="${CSS.escape(wasOpen)}"]`);
  if (reopen) reopen.open = true;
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
    const all = el('button', `Dismiss all ${open.length}`, 'secondary');
    all.type = 'button';
    all.addEventListener('click', () => dismiss(open.map((r) => r.report_id)));
    actions.append(all);
  }

  const items = node.querySelector('.reports');
  for (const report of reports) {
    const item = el('li', null, 'report');
    const head = el('p', null, 'report-head');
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
      item.append(el('p', `${report.status === 'removed' ? 'Recipe deleted' : 'Dismissed'} ${formatDate(report.resolved_at)}`, 'meta'));
    } else {
      const button = el('button', 'Dismiss', 'secondary');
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

async function dismiss(reportIds) {
  if (busy) return;
  busy = true;
  say(reportIds.length === 1 ? 'Dismissing the report…' : `Dismissing ${reportIds.length} reports…`);
  let failure = '';
  for (const id of reportIds) {
    const { error } = await db.rpc('moderator_dismiss_report', { p_report_id: id });
    if (error) {
      failure = await errorCode(error);
      break;
    }
  }
  busy = false;
  await loadReports();
  if (failure) say(messageFor(failure), 'error');
  else say(reportIds.length === 1 ? 'Report dismissed.' : `${reportIds.length} reports dismissed.`, 'ok');
}

function confirmDelete(row) {
  const dialog = $('confirm-delete');
  const open = row.open_reports;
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
  busy = true;
  say(`Deleting “${row.title}”…`);
  const { data, error } = await db.functions.invoke('moderate-recipe', {
    body: { recipe_id: row.recipe_id },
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
    await loadReports();
    say(messageFor(code), 'error');
    return;
  }
  await loadReports();
  const photos = data.photos_removed === 1 ? '1 photo' : `${data.photos_removed} photos`;
  say(`Deleted “${row.title}” and ${photos}; ${data.reports_resolved} report(s) marked removed.`, 'ok');
}

for (const radio of document.querySelectorAll('input[name="status"]')) {
  radio.addEventListener('change', () => {
    currentStatus = radio.value;
    loadReports();
  });
}
$('refresh').addEventListener('click', () => loadReports());

// ---------------------------------------------------------------- start

const { data: start } = await db.auth.getSession();
if (start.session && (await isModerator())) {
  await showQueue(start.session);
} else {
  if (start.session) await signOutHere();
  showLogin();
}
