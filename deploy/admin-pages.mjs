// Pages of the user console (/admin), for administrators only. Rendered by the server like the sign-in pages.
import { esc, messageHtml, page } from './pages.mjs';
import { PEDALS } from './pedals.mjs';

const date = value => (value ? new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
const dateTime = value => (value ? new Date(value).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');

const STYLE = `<style>
  body { align-items: stretch; }
  .auth-brand, .admin { width: 100%; max-width: 1280px; margin-left: auto; margin-right: auto; }
  .admin { padding-left: 16px; padding-right: 16px; }
  .admin .auth-card, .admin .auth-ok, .admin .auth-error { max-width: none; margin-bottom: 16px; }
  .admin h2 { margin: 0 0 12px; font-size: 16px; font-weight: 600; }
  .admin-bar { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 16px; }
  .admin-table-tools { display: flex; flex-wrap: wrap; align-items: end; justify-content: space-between; gap: 12px; margin-bottom: 12px; }
  .admin-search, .admin-page-size { display: flex; align-items: end; gap: 8px; margin: 0; }
  .admin-search input { margin: 0; max-width: 320px; }
  .admin-search .btn, .admin-page-size .btn { flex: none; }
  .admin-page-size label { display: flex; align-items: center; gap: 8px; color: var(--fg-muted); font-size: 12px; }
  .admin-page-size select { min-width: 120px; margin: 0; padding: 7px 10px; color: var(--fg); background: var(--bg); border: 1px solid var(--border); border-radius: var(--radius); font: inherit; }
  .admin-message select, .admin-message textarea { display: block; width: 100%; margin: 0 0 16px; padding: 7px 12px; color: var(--fg); background: var(--bg);
    border: 1px solid var(--border); border-radius: var(--radius); font: inherit; font-size: 14px; }
  .admin-message select { height: 36px; }
  .admin-message textarea { min-height: 160px; resize: vertical; line-height: 1.5; }
  .admin-message .hint { display: block; margin: -10px 0 16px; color: var(--fg-muted); font-size: 12px; }
  .admin-table { max-width: 100%; overflow-x: auto; }
  .admin table { width: 100%; max-width: 100%; border-collapse: collapse; font-size: 13px; }
  .admin th, .admin td { padding: 8px; text-align: left; border-bottom: 1px solid var(--border-muted); white-space: normal; overflow-wrap: anywhere; vertical-align: middle; }
  .admin th a { color: var(--fg-muted); }
  .admin th a[aria-current] { color: var(--fg); font-weight: 600; }
  .admin-accounts-table table { table-layout: fixed; }
  .admin-accounts-table th:nth-child(1), .admin-accounts-table td:nth-child(1) { width: 23%; }
  .admin-accounts-table th:nth-child(2), .admin-accounts-table td:nth-child(2) { width: 10%; }
  .admin-accounts-table th:nth-child(3), .admin-accounts-table td:nth-child(3) { width: 11%; }
  .admin-accounts-table th:nth-child(4), .admin-accounts-table td:nth-child(4),
  .admin-accounts-table th:nth-child(5), .admin-accounts-table td:nth-child(5),
  .admin-accounts-table th:nth-child(6), .admin-accounts-table td:nth-child(6) { width: 6%; }
  .admin-accounts-table th:nth-child(7), .admin-accounts-table td:nth-child(7) { width: 10%; }
  .admin-accounts-table th:nth-child(8), .admin-accounts-table td:nth-child(8) { width: 16%; }
  .admin .acts { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; min-width: 0; }
  .admin .acts form { margin: 0; }
  .admin .btn { width: auto; }
  .admin .acts .btn { width: auto; white-space: nowrap; }
  .admin .tag { padding: 0 7px; border: 1px solid var(--border); border-radius: 2em; font-size: 12px; color: var(--fg-muted); }
  .admin .tag.admin-role { color: #d29922; border-color: rgba(210, 153, 34, .5); }
  .admin .muted { color: var(--fg-muted); }
  .admin code { font: 12px var(--mono); overflow-wrap: anywhere; white-space: normal; }
  .admin-table-footer { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; margin-top: 14px; }
  .admin-pagination { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; }
  .admin-pagination .current { color: var(--fg); border-color: var(--accent); background: var(--bg-inset); }
  .admin-pagination .disabled { opacity: .45; pointer-events: none; }
  .admin-results { margin: 8px 0 0; color: var(--fg-muted); font-size: 12px; }
  .admin-delete-popover { max-width: min(560px, calc(100vw - 32px)); padding: 16px; color: var(--fg); background: var(--bg-subtle); border: 1px solid var(--border-muted); border-radius: var(--radius); box-shadow: 0 12px 40px rgba(0, 0, 0, .45); }
  .admin-delete-popover::backdrop { background: rgba(0, 0, 0, .55); }
  .admin-delete-popover p { margin: 0 0 16px; line-height: 1.5; }
  .admin-delete-popover .acts { display: flex; flex-wrap: wrap; gap: 8px; }
  .admin-delete-popover .acts form { margin: 0; }
  .admin-changelog-table .entry-object { margin-top: 4px; color: var(--fg-muted); font-size: 12px; line-height: 1.45; }
  .admin-changelog-table .entry-object a { color: var(--accent); }
  .admin-changelog-table .tag { display: inline-block; }
  .admin-edit { display: inline-block; }
  .admin-edit summary { list-style: none; cursor: pointer; }
  .admin-edit summary::-webkit-details-marker { display: none; }
  .admin-edit[open] { min-width: min(460px, 70vw); }
  .admin-edit-form { margin-top: 10px; padding: 12px; background: var(--bg-inset); border: 1px solid var(--border-muted); border-radius: var(--radius); }
  .admin-edit-form input, .admin-edit-form textarea { display: block; width: 100%; margin: 0 0 10px; padding: 7px 10px; color: var(--fg); background: var(--bg); border: 1px solid var(--border); border-radius: var(--radius); font: inherit; font-size: 13px; }
  .admin-edit-form textarea { min-height: 90px; resize: vertical; }
  .admin-edit-form label { display: block; margin: 0 0 5px; color: var(--fg-muted); font-size: 12px; }
  @media (max-width: 900px) {
    .admin-accounts-table thead { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
    .admin-accounts-table tbody { display: grid; gap: 12px; }
    .admin-accounts-table tr { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px 16px; padding: 12px 0; border-bottom: 1px solid var(--border-muted); }
    .admin-accounts-table td { display: grid; grid-template-columns: minmax(6.5rem, 34%) minmax(0, 1fr); gap: 8px; align-items: start; padding: 4px 0; border: 0; }
    .admin-accounts-table td::before { content: attr(data-label); color: var(--fg-muted); font-size: 12px; }
    .admin-accounts-table td:last-child { grid-column: 1 / -1; }
    .admin-accounts-table td:last-child::before { content: none; }
  }
  @media (max-width: 560px) {
    .admin-table-tools { align-items: stretch; }
    .admin-search, .admin-page-size { align-items: stretch; flex-wrap: wrap; }
    .admin-search input { flex: 1 1 180px; max-width: none; }
    .admin-page-size label { flex: 1 1 180px; }
    .admin-page-size select { width: 100%; }
    .admin-table-footer { align-items: stretch; }
    .admin-pagination { justify-content: center; }
  }
  @media (max-width: 560px) {
    .admin-accounts-table tr { grid-template-columns: 1fr; }
    .admin-accounts-table td { grid-template-columns: minmax(6rem, 30%) minmax(0, 1fr); }
  }
</style>`;

const bar = `<nav class="admin-bar"><a class="btn btn-sm" href="/">&larr; Back to the site</a><a class="btn btn-sm" href="/admin">Users</a><a class="btn btn-sm" href="/admin/activity">Activity</a><a class="btn btn-sm" href="/change-log">Change log</a></nav>`;
const act = (action, id, label, extra = '') => `<form method="post" action="/admin/${action}"><input type="hidden" name="id" value="${esc(id)}">${extra}<button class="btn btn-sm" type="submit">${esc(label)}</button></form>`;
const confirmDelete = user => {
  const popoverId = `delete-confirm-${user.id}`;
  return `<button class="btn btn-sm btn-danger" type="button" popovertarget="${esc(popoverId)}">Delete</button>
    <div id="${esc(popoverId)}" class="admin-delete-popover" popover="auto">
      <p>Delete the account of <b>${esc(user.email)}</b> and everything kept in it (${PEDALS.reduce((sum, { id }) => sum + user[id], 0)} patches)? Patches stored in their browsers stay there. This can't be undone.</p>
      <div class="acts"><button class="btn" type="button" popovertarget="${esc(popoverId)}" popovertargetaction="hide">Cancel</button>
        <form method="post" action="/admin/delete"><input type="hidden" name="id" value="${esc(user.id)}"><button class="btn btn-danger" type="submit">Delete the account</button></form>
      </div>
    </div>`;
};

const COLUMNS = [['email', 'Email'], ['name', 'Name'], ['created', 'Signed up'], ...PEDALS.map(({ id, name }) => [id, name]), ['change', 'Last change']];

export function adminPage({ me, users, recipients = users, query = '', sort = 'created', dir = 'desc', pageNumber = 1, pageSize = 25, pageCount = 1, totalUsers = users.length, note = '', error = '', link = '', log, inbox = [], message = {}, changelog = {}, changelogEntries = [] }) {
  const sizeParam = pageSize === 0 ? 'all' : String(pageSize);
  const navigationParams = (targetPage, extra = {}) => new URLSearchParams({ ...(query ? { q: query } : {}), sort, dir, size: sizeParam, page: String(targetPage), ...extra });
  const sortLink = key => {
    const nextDir = sort === key && dir === 'desc' ? 'asc' : 'desc';
    const params = new URLSearchParams({ ...(query ? { q: query } : {}), sort: key, dir: nextDir, size: sizeParam, page: '1' });
    return `<a href="/admin?${esc(params)}"${sort === key ? ' aria-current="true"' : ''}>${sort === key ? (dir === 'desc' ? '↓ ' : '↑ ') : ''}`;
  };
  const pageLink = (target, label, extraClass = '') => `<a class="btn btn-sm${extraClass ? ` ${extraClass}` : ''}" href="/admin?${esc(navigationParams(target))}">${esc(label)}</a>`;
  const pageButtons = pageCount <= 7 ? Array.from({ length: pageCount }, (_, i) => i + 1) : [1, ...(pageNumber > 3 ? ['…'] : []), ...new Set([pageNumber - 1, pageNumber, pageNumber + 1].filter(n => n > 1 && n < pageCount)), ...(pageNumber < pageCount - 2 ? ['…'] : []), pageCount];
  const pagination = pageCount > 1 ? `<nav class="admin-pagination" aria-label="Users pages">
    ${pageLink(Math.max(1, pageNumber - 1), 'Previous', pageNumber === 1 ? 'disabled' : '')}
    ${pageButtons.map(value => value === '…' ? '<span class="muted" aria-hidden="true">…</span>' : pageLink(value, String(value), value === pageNumber ? 'current' : '')).join('')}
    ${pageLink(Math.min(pageCount, pageNumber + 1), 'Next', pageNumber === pageCount ? 'disabled' : '')}
  </nav>` : '';
  const rows = users.map(u => `<tr>
    <td data-label="Email"><a href="/admin/user/${esc(u.id)}">${esc(u.email)}</a> ${u.role === 'admin' ? '<span class="tag admin-role">admin</span>' : ''}</td>
    <td data-label="Name">${esc(u.name) || '<span class="muted">—</span>'}</td><td data-label="Signed up">${date(u.created_at)}</td>
    ${PEDALS.map(({ id, name }) => `<td data-label="${name}">${u[id]}</td>`).join('')}<td data-label="Last change">${dateTime(u.last_change)}</td>
    <td data-label="Actions">${u.id === me.id ? '<span class="muted">you</span>' : `<div class="acts">
      ${act('reset', u.id, 'Send reset link')}
      ${confirmDelete(u)}</div>`}</td></tr>`).join('');
  const messageDate = message.date || new Date().toISOString().slice(0, 10);
  const changelogDate = changelog.date || messageDate;
  const changelogKind = changelog.kind || 'Change log';
  const recipientOptions = recipients.map(u => `<option value="${esc(u.id)}"${message.recipient === u.id ? ' selected' : ''}>${esc(u.email)}${u.name ? ` — ${esc(u.name)}` : ''}${u.role === 'admin' ? ' (admin)' : ''}</option>`).join('');
  const inboxSection = inbox.length ? `<section class="auth-card admin-inbox"><h2>New messages</h2>${inbox.map(m => `<article class="account-message">
    <div class="account-message-head"><h3>${esc(m.title)}</h3><time datetime="${esc(m.message_date)}">${esc(date(m.message_date))}</time></div>
    <div class="account-message-body">${messageHtml(m.objects)}</div>
  </article>`).join('')}</section>` : '';
  return page('Users', `${STYLE}<main class="admin">${bar}
${error ? `<div class="auth-error" role="alert">${esc(error)}</div>` : ''}${note ? `<div class="auth-ok" role="status">${esc(note)}${link ? `<br><code>${esc(link)}</code>` : ''}</div>` : ''}
${inboxSection}
<section class="auth-card"><h2>Accounts</h2>
  <div class="admin-table-tools">
    <form class="admin-search" method="get" action="/admin"><input name="q" type="search" placeholder="Search by email or name" value="${esc(query)}" aria-label="Search accounts">
      <input type="hidden" name="sort" value="${esc(sort)}"><input type="hidden" name="dir" value="${esc(dir)}"><input type="hidden" name="size" value="${esc(sizeParam)}"><input type="hidden" name="page" value="1"><button class="btn btn-sm" type="submit">Search</button></form>
    <form class="admin-page-size" method="get" action="/admin"><input type="hidden" name="q" value="${esc(query)}"><input type="hidden" name="sort" value="${esc(sort)}"><input type="hidden" name="dir" value="${esc(dir)}"><input type="hidden" name="page" value="1">
      <label>Show <select name="size"><option value="25"${pageSize === 25 ? ' selected' : ''}>25 users</option><option value="50"${pageSize === 50 ? ' selected' : ''}>50 users</option><option value="100"${pageSize === 100 ? ' selected' : ''}>100 users</option><option value="all"${pageSize === 0 ? ' selected' : ''}>All users</option></select></label><button class="btn btn-sm" type="submit">Apply</button></form>
  </div>
  <div class="admin-table admin-accounts-table"><table aria-label="Accounts"><thead><tr>${COLUMNS.map(([key, label]) => `<th scope="col">${sortLink(key)}${label}</a></th>`).join('')}<th scope="col">Actions</th></tr></thead>
  <tbody>${rows || `<tr><td colspan="8" class="muted">No accounts${query ? ' match this search' : ''}.</td></tr>`}</tbody></table></div>
  <div class="admin-table-footer">${pagination}<a class="btn btn-sm" href="/admin/users.xlsx?${esc(navigationParams(1))}">Download users (.xlsx)</a></div>
  <p class="admin-results">${totalUsers ? `Showing ${(pageNumber - 1) * (pageSize || totalUsers) + 1}–${Math.min(totalUsers, pageNumber * (pageSize || totalUsers))} of ${totalUsers} users` : 'No users found'}</p>
</section>
<section class="auth-card"><h2>Admin log</h2>
  ${log.length ? `<div class="admin-table"><table><tbody>${log.map(l => `<tr><td>${dateTime(l.at)}</td><td>${esc(l.admin_email || '(deleted)')}</td><td>${esc(l.action)}</td><td>${esc(l.target_email || l.target_id || '')}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">No admin actions yet.</p>'}
</section>
<section class="auth-card"><h2>Change log rows</h2>
  ${changelogEntries.length ? `<div class="admin-table admin-changelog-table"><table><thead><tr><th>Date</th><th>Type</th><th>Title and object</th><th>Actions</th></tr></thead><tbody>${changelogEntries.map(entry => {
    const popoverId = `delete-changelog-${entry.id}`;
    return `<tr><td>${date(entry.entry_date)}</td><td><span class="tag">${esc(entry.kind || 'Change log')}</span></td><td><b>${esc(entry.title)}</b><div class="entry-object">${messageHtml(entry.objects)}</div></td><td><div class="acts">
      <details class="admin-edit"><summary class="btn btn-sm">Edit</summary><form class="admin-edit-form" method="post" action="/admin/changelog/update">
        <input type="hidden" name="id" value="${esc(entry.id)}">
        <label>Type<input name="kind" maxlength="40" value="${esc(entry.kind || 'Change log')}" required></label>
        <label>Date<input name="date" type="date" value="${esc(entry.entry_date)}" required></label>
        <label>Title<input name="title" maxlength="160" value="${esc(entry.title)}" required></label>
        <label>Objects<textarea name="objects" maxlength="10000" required>${esc(entry.objects)}</textarea></label>
        <button class="btn btn-primary btn-sm" type="submit">Save changes</button>
      </form></details>
      <button class="btn btn-sm btn-danger" type="button" popovertarget="${esc(popoverId)}">Delete</button>
      <div id="${esc(popoverId)}" class="admin-delete-popover" popover="auto"><p>Delete the change-log row <b>${esc(entry.title)}</b>? This can't be undone.</p><div class="acts"><button class="btn" type="button" popovertarget="${esc(popoverId)}" popovertargetaction="hide">Cancel</button><form method="post" action="/admin/changelog/delete"><input type="hidden" name="id" value="${esc(entry.id)}"><button class="btn btn-danger" type="submit">Delete the row</button></form></div></div>
    </div></td></tr>`;
  }).join('')}</tbody></table></div>` : '<p class="muted">No manually created rows yet.</p>'}
</section>
<section class="auth-card admin-message"><h2>Send a message</h2>
  <p>Create an in-app message for one account or every account. Administrator accounts are included, and you can select yourself for an admin-to-admin test. Full <code>http(s)</code> links in Objects become clickable links.</p>
  ${message.error ? `<div class="auth-error" role="alert">${esc(message.error)}</div>` : ''}
  <form method="post" action="/admin/message">
    <label for="message-recipient">To</label>
    <select id="message-recipient" name="recipient" required>
      <option value="all"${message.recipient === 'all' || !message.recipient ? ' selected' : ''}>All users (including admins)</option>
      ${recipientOptions}
    </select>
    <label for="message-date">Date</label>
    <input id="message-date" name="date" type="date" value="${esc(messageDate)}" required>
    <label for="message-title">Title</label>
    <input id="message-title" name="title" type="text" maxlength="160" value="${esc(message.title || '')}" required>
    <label for="message-objects">Objects</label>
    <textarea id="message-objects" name="objects" maxlength="10000" required>${esc(message.objects || '')}</textarea>
  <span class="hint">The message appears in the recipient's interface on the next access. Emoji are supported. Paste complete http:// or https:// links to make them clickable.</span>
    <button class="btn btn-primary" type="submit">Send message</button>
  </form>
</section>
<section id="add-changelog" class="auth-card admin-message"><h2>Add a log entry</h2>
  <p>Add a public timeline row without sending a message to users. Use Type to label it as a feature, fix, notice or another kind of update.</p>
  ${changelog.error ? `<div class="auth-error" role="alert">${esc(changelog.error)}</div>` : ''}
  <form method="post" action="/admin/changelog">
    <label for="changelog-kind">Type</label>
    <input id="changelog-kind" name="kind" type="text" maxlength="40" value="${esc(changelogKind)}" required>
    <label for="changelog-date">Date</label>
    <input id="changelog-date" name="date" type="date" value="${esc(changelogDate)}" required>
    <label for="changelog-title">Title</label>
    <input id="changelog-title" name="title" type="text" maxlength="160" value="${esc(changelog.title || '')}" required>
    <label for="changelog-objects">Objects</label>
    <textarea id="changelog-objects" name="objects" maxlength="10000" required>${esc(changelog.objects || '')}</textarea>
    <button class="btn btn-primary" type="submit">Add log entry</button>
  </form>
</section></main>`);
}

export function adminUserPage({ user, pedals }) {
  const sections = PEDALS.map(({ id: pedal, name: label }) => {
    const list = pedals[pedal] || [];
    return `<section class="auth-card"><h2>${label} patches (${list.length})</h2>${list.length ? `<div class="admin-table"><table><thead><tr><th>Name</th><th>Effects</th><th>Last change</th></tr></thead><tbody>
      ${list.map(p => `<tr><td>${esc(p.name) || '<span class="muted">(no name)</span>'}</td><td>${p.effects?.length ?? 0}</td><td>${dateTime(p.updatedAt)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">None.</p>'}</section>`;
  }).join('');
  return page(user.email, `${STYLE}<main class="admin">${bar}
<section class="auth-card"><p><b>${esc(user.email)}</b>${user.name ? ` · ${esc(user.name)}` : ''} · ${user.role === 'admin' ? 'admin' : 'user'} · ${user.email_verified_at ? 'email confirmed' : 'email not confirmed'}<br>
<span class="muted">Signed up ${dateTime(user.created_at)} · last sign-in ${dateTime(user.last_login)}</span></p>
<p class="muted">Read only: this page shows the account's patches to help with problems; it cannot change them.</p></section>
${sections}</main>`);
}

// Most active accounts (GET /admin/activity): ranked by days with activity, then synced changes, edited patches, page loads.
export function adminActivityPage({ me, users, days, periods, firstDay, keptDays }) {
  const max = Math.max(1, ...users.map(u => u.active_days));
  const rows = users.map((u, i) => `<tr>
    <td data-label="#">${i + 1}</td>
    <td data-label="Email"><a href="/admin/user/${esc(u.id)}">${esc(u.email)}</a> ${u.role === 'admin' ? '<span class="tag admin-role">admin</span>' : ''}${u.id === me.id ? ' <span class="muted">you</span>' : ''}${u.name ? `<div class="muted">${esc(u.name)}</div>` : ''}</td>
    <td data-label="Pedals">${PEDALS.map(({ id, name }) => { const h = u.pedals?.find(x => x.pedal === id); return h ? `<span class="tag">${esc(name)} ${h.n}</span>` : ''; }).filter(Boolean).join(' ') || '<span class="muted">none</span>'}</td>
    <td data-label="Active days"><span class="admin-meter" style="--w:${Math.round(u.active_days / max * 100)}%"></span>${u.active_days}</td>
    <td data-label="Changes synced">${u.changes}</td><td data-label="Syncs">${u.syncs}</td>
    <td data-label="Patches edited">${u.edited}</td><td data-label="Page loads">${u.visits}</td>
    <td data-label="Last active">${date(u.last_active)}</td><td data-label="Last sign-in">${dateTime(u.last_login)}</td></tr>`).join('');
  const switcher = periods.map(n => `<a class="btn btn-sm${n === days ? ' current' : ''}" href="/admin/activity?days=${n}"${n === days ? ' aria-current="page"' : ''}>Last ${n} days</a>`).join('');
  return page('Activity', `${STYLE}<style>
  .admin-meter { display: inline-block; width: 60px; height: 6px; margin-right: 8px; vertical-align: middle; border-radius: 3px;
    background: linear-gradient(to right, var(--accent) var(--w), var(--border-muted) var(--w)); }
  .admin-activity-tools { display: flex; flex-wrap: wrap; gap: 5px; margin-bottom: 12px; }
  .admin-activity-tools .current { color: var(--fg); border-color: var(--accent); background: var(--bg-inset); }
</style><main class="admin">${bar}
<section class="auth-card"><h2>Most active users</h2>
  <nav class="admin-activity-tools" aria-label="Period">${switcher}</nav>
  ${users.length ? `<div class="admin-table admin-activity-table"><table aria-label="Most active users"><thead><tr><th>#</th><th>Email</th><th>Pedals</th><th>Active days</th><th>Changes synced</th><th>Syncs</th><th>Patches edited</th><th>Page loads</th><th>Last active</th><th>Last sign-in</th></tr></thead>
  <tbody>${rows}</tbody></table></div>` : `<p class="muted">No account was active in the last ${days} days.</p>`}
  <p class="admin-results">Ranked by active days, then changes synced, patches edited and page loads.
    <b>Active days</b>, <b>Changes synced</b> (patches, deletions and settings a sync changed in the account), <b>Syncs</b> and <b>Page loads</b> (pages opened while signed in) are daily counters kept ${keptDays} days${firstDay ? `, recorded since ${date(firstDay)}` : ', not recorded yet'}.
    <b>Pedals</b> lists the pedals the account keeps saved patches for, with how many; it shows what is stored, not what was used in the period.
    <b>Patches edited</b> counts the account's patches whose last change falls in the period, so it also covers the time before the counters.</p>
</section></main>`);
}
