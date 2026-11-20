// Feature #41 – development / staging / production versions of an app, with publishing.
// Off by default: everyone sees the latest design (as before). When an app turns publishing on:
//   • builders edit the DRAFT (apps.definition) – changes reach nobody else until published;
//   • users chosen as testers see STAGING; everyone else, the customer portal, workflows and schedules use PRODUCTION;
//   • data changes the design implies (moving a renamed field's values) happen when publishing to production.
// Each publish stores a numbered version; any version can be promoted or copied back into the draft (roll back).
//   GET  /api/apps/:app/publishing                 status, version history, what changed in the draft, testers
//   POST /api/apps/:app/publishing  {enabled}      turn on (creates version 1 in production) / off
//   POST /api/apps/:app/publish     {env, notes, versionId?}   draft (or a stored version) → staging | production
//   POST /api/apps/:app/versions/:id/restore       copy a version into the draft
//   PUT  /api/apps/:app/testers/:userId {tester}   who sees staging
// Builders can preview another environment with ?env=staging|production on GET /api/apps(/:id).
module.exports = function publishing(ctx) {
  const { db, send, readBody, HttpError, need, canBuild } = ctx;
  if (!db.prepare('PRAGMA table_info(apps)').all().some((c) => c.name === 'publishing')) db.exec('ALTER TABLE apps ADD COLUMN publishing INTEGER NOT NULL DEFAULT 0');
  if (!db.prepare('PRAGMA table_info(app_access)').all().some((c) => c.name === 'tester')) db.exec('ALTER TABLE app_access ADD COLUMN tester INTEGER NOT NULL DEFAULT 0');
  db.exec(`CREATE TABLE IF NOT EXISTS app_versions (
    id TEXT PRIMARY KEY, app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE, version INTEGER NOT NULL, env TEXT NOT NULL,
    name TEXT NOT NULL, definition TEXT NOT NULL, notes TEXT, published_by TEXT, published_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS app_versions_by_app ON app_versions(app_id, env, version);`);
  const isOn = (appId) => !!db.prepare('SELECT publishing FROM apps WHERE id = ?').get(appId)?.publishing;
  const latest = (appId, env) => db.prepare('SELECT * FROM app_versions WHERE app_id = ? AND env = ? ORDER BY version DESC LIMIT 1').get(appId, env);
  const isTester = (userId, appId) => !!db.prepare('SELECT tester FROM app_access WHERE user_id = ? AND app_id = ?').get(userId, appId)?.tester;

  // Which version a request works with. `me` null = the system (schedules, emails, approvals): production.
  function envFor(me, appId, preview) {
    if (!isOn(appId)) return 'draft';
    if (me && canBuild(me)) return ['staging', 'production'].includes(preview) ? preview : 'draft';
    if (me && me.role === 'user' && isTester(me.id, appId)) return 'staging';
    return 'production';
  }
  // The app row with the definition of that version swapped in.
  ctx.liveRow = (row, me, preview) => {
    if (!row || !row.publishing) return row;
    const env = envFor(me, row.id, preview);
    if (env === 'draft') return { ...row, env: 'draft' };
    const v = (env === 'staging' && latest(row.id, 'staging')) || latest(row.id, 'production');
    return v ? { ...row, definition: v.definition, name: v.name, env, version: v.version } : { ...row, env: 'draft' };
  };
  ctx.publishingOn = isOn;

  // A readable list of what differs between two designs.
  function changes(from, to) {
    const out = [], byId = (l) => new Map((l || []).map((x) => [x.id, x]));
    const fa = byId(from.forms), fb = byId(to.forms);
    for (const [id, f] of fb) if (!fa.has(id)) out.push(`New form “${f.name}”`);
    for (const [id, f] of fa) if (!fb.has(id)) out.push(`Form “${f.name}” removed`);
    for (const [id, f] of fb) {
      const o = fa.get(id); if (!o) continue;
      if (o.name !== f.name) out.push(`Form “${o.name}” renamed to “${f.name}”`);
      const xa = byId(o.fields), xb = byId(f.fields);
      for (const [xid, x] of xb) { const p = xa.get(xid); if (!p) out.push(`${f.name}: new field “${x.label}”`); else if (p.name !== x.name || p.label !== x.label) out.push(`${f.name}: field “${p.label}” renamed to “${x.label}”`); else if (JSON.stringify(p) !== JSON.stringify(x)) out.push(`${f.name}: field “${x.label}” changed`); }
      for (const [xid, x] of xa) if (!xb.has(xid)) out.push(`${f.name}: field “${x.label}” removed`);
    }
    for (const k of ['reports', 'workflows', 'pages', 'approvals', 'templates']) {
      const a = byId(from[k]), b = byId(to[k]), label = k.slice(0, -1);
      for (const [id, x] of b) if (!a.has(id)) out.push(`New ${label} “${x.name}”`); else if (JSON.stringify(a.get(id)) !== JSON.stringify(x)) out.push(`${label[0].toUpperCase() + label.slice(1)} “${x.name}” changed`);
      for (const [id, x] of a) if (!b.has(id)) out.push(`${label[0].toUpperCase() + label.slice(1)} “${x.name}” removed`);
    }
    for (const k of ['portal', 'permissions', 'functions', 'region', 'translations', 'agents', 'payments', 'tests', 'testsBeforePublish']) if (JSON.stringify(from[k] ?? null) !== JSON.stringify(to[k] ?? null)) out.push(`${k[0].toUpperCase() + k.slice(1)} settings changed`);
    if ((from.name || '') !== (to.name || '')) out.push(`App renamed to “${to.name}”`);
    return out;
  }
  const defOf = (row) => ({ ...JSON.parse(row.definition), name: row.name });
  function store(appId, env, def, name, notes, me) {
    const version = (db.prepare('SELECT MAX(version) AS v FROM app_versions WHERE app_id = ?').get(appId).v || 0) + 1;
    const id = ctx.newId();
    const { name: _n, ...body } = def;
    db.prepare('INSERT INTO app_versions (id, app_id, version, env, name, definition, notes, published_by, published_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, appId, version, env, name, JSON.stringify(body), String(notes || '').slice(0, 500), me?.id || null, Date.now());
    return { id, version };
  }

  async function handle(req, res, parts, url, me) {
    if (parts[0] !== 'api' || parts[1] !== 'apps' || !['publishing', 'publish', 'versions', 'testers'].includes(parts[3])) return false;
    if (!me) throw new HttpError(401, 'Not signed in');
    need(canBuild(me), 'Only admins and developers can publish apps');
    const appId = parts[2], row = db.prepare('SELECT * FROM apps WHERE id = ?').get(appId);
    if (!row) throw new HttpError(404, 'App not found');
    const m = req.method;

    if (parts[3] === 'publishing' && m === 'GET') {
      const versions = db.prepare('SELECT v.*, u.name AS by_name FROM app_versions v LEFT JOIN users u ON u.id = v.published_by WHERE v.app_id = ? ORDER BY v.version DESC LIMIT 100').all(appId);
      const prod = latest(appId, 'production'), stg = latest(appId, 'staging');
      const draft = defOf(row);
      return send(res, 200, {
        enabled: !!row.publishing,
        production: prod ? prod.version : null, staging: stg && (!prod || stg.version > prod.version) ? stg.version : null,
        draftChanges: prod ? changes({ ...JSON.parse(prod.definition), name: prod.name }, draft) : [],
        stagingChanges: stg && prod && stg.version > prod.version ? changes({ ...JSON.parse(prod.definition), name: prod.name }, { ...JSON.parse(stg.definition), name: stg.name }) : [],
        versions: versions.map((v) => ({ id: v.id, version: v.version, env: v.env, notes: v.notes, by: v.by_name, at: v.published_at })),
        testers: db.prepare("SELECT u.id, u.name, u.email, a.tester FROM app_access a JOIN users u ON u.id = a.user_id WHERE a.app_id = ? AND u.role = 'user' ORDER BY u.name").all(appId).map((u) => ({ id: u.id, name: u.name, email: u.email, tester: !!u.tester })),
      }), true;
    }
    if (parts[3] === 'publishing' && m === 'POST') {
      const b = await readBody(req), on = !!b.enabled;
      ctx.tx(() => {
        if (on && !latest(appId, 'production')) store(appId, 'production', defOf(row), row.name, 'Publishing turned on – the design at that moment', me);
        if (!on && row.publishing) {
          // Turning it off makes the draft live for everyone, so the data moves to the draft's field names now.
          const prod = latest(appId, 'production'); if (prod) ctx.migrateData(appId, JSON.parse(prod.definition), JSON.parse(row.definition));
        }
        db.prepare('UPDATE apps SET publishing = ? WHERE id = ?').run(on ? 1 : 0, appId);
      });
      ctx.auditLog?.(on ? 'app.publishing_on' : 'app.publishing_off', { appId, target: row.name });
      return send(res, 200, { enabled: on }), true;
    }
    need(row.publishing, 'Turn publishing on for this app first');
    if (parts[3] === 'publish' && m === 'POST') {
      const b = await readBody(req), env = b.env;
      if (!['staging', 'production'].includes(env)) throw new HttpError(400, 'Publish to "staging" or "production"');
      let def = defOf(row), name = row.name, from = 'draft';
      if (b.versionId) { const v = db.prepare('SELECT * FROM app_versions WHERE id = ? AND app_id = ?').get(String(b.versionId), appId); if (!v) throw new HttpError(404, 'Version not found'); def = { ...JSON.parse(v.definition), name: v.name }; name = v.name; from = `version ${v.version}`; }
      // #50: when the app asks for it, its tests must pass on the design going to production
      if (env === 'production' && def.testsBeforePublish && ctx.appTests) {
        const r = ctx.appTests.runAll({ ...def, id: appId, name }, me);
        if (r.failed) throw new HttpError(409, `${r.failed} of ${r.ran} app test${r.ran === 1 ? '' : 's'} failed, so this wasn’t published: ${r.results.filter((x) => !x.ok).map((x) => `“${x.name}” – ${x.failures[0]}`).join('; ').slice(0, 600)}`);
      }
      const out = ctx.tx(() => {
        const prev = latest(appId, 'production');
        if (env === 'production' && prev) ctx.migrateData(appId, JSON.parse(prev.definition), def);   // the data follows the design now
        return store(appId, env, def, name, b.notes, me);
      });
      ctx.auditLog?.('app.published', { appId, target: row.name, env, version: out.version, from });
      return send(res, 200, { env, version: out.version }), true;
    }
    if (parts[3] === 'versions' && parts[5] === 'restore' && m === 'POST') {
      const v = db.prepare('SELECT * FROM app_versions WHERE id = ? AND app_id = ?').get(parts[4], appId);
      if (!v) throw new HttpError(404, 'Version not found');
      db.prepare('UPDATE apps SET definition = ?, name = ?, updated_at = ? WHERE id = ?').run(v.definition, v.name, Date.now(), appId);
      ctx.auditLog?.('app.version_restored', { appId, target: row.name, version: v.version });
      return send(res, 200, { restored: v.version }), true;
    }
    if (parts[3] === 'testers' && parts.length === 5 && m === 'PUT') {
      const b = await readBody(req);
      const r = db.prepare('UPDATE app_access SET tester = ? WHERE user_id = ? AND app_id = ?').run(b.tester ? 1 : 0, parts[4], appId);
      if (!r.changes) throw new HttpError(404, 'That user has no access to this app');
      ctx.auditLog?.('app.tester_changed', { appId, target: parts[4], tester: !!b.tester });
      return send(res, 200, { ok: true }), true;
    }
    throw new HttpError(404, 'No such endpoint');
  }
  return { handle, changes };
};
