// Feature #46 – PDFs of records (default layout or the app's record templates) and of report tables; email attachments.
//   GET  /api/apps/:app/forms/:form/records/:id/pdf?template=<id|default>&download=1
//   POST /api/apps/:app/forms/:form/pdf-table  { title, columns, filters, quick, search, sort }   (a report as a PDF table)
// Templates live in the app definition: templates: [{ id, name, formId, title, body (rich text with {{Field}}), pageSize, landscape }]
// Placeholders: {{Field link name}}, {{_all}} (every field as a table), {{_app}}, {{_form}}, {{_date}}, {{_id}}.
// Subform, image and signature placeholders on a line of their own become a table / picture.
// Permissions apply: only records the person can see, without hidden fields. Text uses the bundled DejaVu Sans font
// (Latin, Greek, Cyrillic and common symbols such as ₹); scripts it lacks (e.g. Devanagari) print via the browser instead.
const fs = require('node:fs');
const path = require('node:path');
const Rich = require('../public/richtext.js');

const FONT = path.join(__dirname, '..', 'assets', 'fonts');
const F = { regular: path.join(FONT, 'DejaVuSans.ttf'), bold: path.join(FONT, 'DejaVuSans-Bold.ttf'), italic: path.join(FONT, 'DejaVuSans-Oblique.ttf') };
const INK = '#1c2230', MUTED = '#667085', LINE = '#d0d5dd', ACCENT = '#3b5bdb';

module.exports = function pdf(ctx) {
  const { db, send, readBody, HttpError, need, canBuild } = ctx;
  let PDFDocument; const lib = () => (PDFDocument ||= require('pdfkit'));
  if (!db.prepare('PRAGMA table_info(emails)').all().some((c) => c.name === 'attach')) db.exec('ALTER TABLE emails ADD COLUMN attach TEXT');

  // ---------- values as text ----------
  const titleField = (def, formId) => (def.forms || []).find((f) => f.id === formId)?.fields.find((x) => x.type !== 'lookup')?.name;
  function lookupTitle(def, appId, formId, id) {
    if (!id) return ''; const tf = titleField(def, formId);
    const r = db.prepare('SELECT data FROM records WHERE id = ? AND app_id = ? AND form_id = ?').get(String(id), appId, formId);
    return r ? String(JSON.parse(r.data)[tf] ?? id) : '';
  }
  // Money and dates follow the app's region (#47): App settings → Region. Defaults match what PDFs always showed.
  const regionOf = (def) => ({ locale: '', currency: 'INR', dateFormat: '', ...(def?.region || {}) });
  const money = (n, def) => { const r = regionOf(def); try { return new Intl.NumberFormat(r.locale || 'en-IN', { style: 'currency', currency: r.currency }).format(Number(n)); } catch { return Number(n).toFixed(2); } };
  const dateText = (v, def) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v)); if (!m) return String(v);
    const [, Y, M, D] = m, r = regionOf(def);
    if (r.dateFormat === 'iso') return `${Y}-${M}-${D}`;
    if (r.dateFormat === 'mdy') return `${M}/${D}/${Y}`;
    if (r.dateFormat === 'dmy_dot') return `${D}.${M}.${Y}`;
    if (r.dateFormat === 'long' || r.dateFormat === 'locale') return new Date(+Y, +M - 1, +D).toLocaleDateString(r.locale || 'en-IN', r.dateFormat === 'long' ? { day: 'numeric', month: 'short', year: 'numeric' } : undefined);
    return `${D}/${M}/${Y}`;   // printed documents default to day/month/year
  };
  function text(def, appId, x, v) {
    if (v == null || v === '') return '';
    switch (x.type) {
      case 'lookup': return lookupTitle(def, appId, x.lookupForm, v);
      case 'checkbox': return v ? 'Yes' : 'No';
      case 'currency': return Number.isFinite(Number(v)) ? money(v, def) : String(v);
      case 'multiselect': return [].concat(v).join(', ');
      case 'rating': return '★'.repeat(+v || 0) + '☆'.repeat(Math.max(0, (x.max || 5) - (+v || 0)));
      case 'richtext': return Rich.toText(v);
      case 'address': return ['street', 'city', 'state', 'postal', 'country'].map((k) => v[k]).filter(Boolean).join('\n');
      case 'file': case 'image': return v.name || '';
      case 'signature': return '(signed)';
      case 'subform': return `${Array.isArray(v) ? v.length : 0} rows`;
      case 'date': return dateText(v, def);
      case 'datetime': return String(v).replace('T', ' ');
      case 'number': case 'decimal': case 'formula': if (typeof v === 'number') return v.toLocaleString('en-IN', { maximumFractionDigits: 4 }); break;
    }
    return Array.isArray(v) ? v.join(', ') : typeof v === 'object' ? JSON.stringify(v) : String(v);
  }
  function imageOf(x, v) {
    try {
      if (x.type === 'signature' && /^data:image\/png;base64,/.test(v)) return Buffer.from(v.split(',')[1], 'base64');
      if (x.type === 'image' && v?.id && /^[0-9a-f]{32}$/.test(v.id) && /^image\/(png|jpeg)$/.test(v.type)) return fs.readFileSync(path.join(ctx.uploadDir, v.id));
    } catch {}
    return null;
  }

  // ---------- drawing ----------
  function newDoc(opts = {}) {
    const PDF = lib();
    const doc = new PDF({ size: opts.pageSize === 'Letter' ? 'LETTER' : 'A4', layout: opts.landscape ? 'landscape' : 'portrait', margins: { top: 50, bottom: 60, left: 50, right: 50 }, bufferPages: true, info: { Title: opts.title || 'AppForge', Producer: 'AppForge' } });
    doc.registerFont('R', F.regular); doc.registerFont('B', F.bold); doc.registerFont('I', F.italic);
    doc.font('R').fontSize(10).fillColor(INK);
    return doc;
  }
  const W = (doc) => doc.page.width - doc.page.margins.left - doc.page.margins.right;
  const bottom = (doc) => doc.page.height - doc.page.margins.bottom;
  const room = (doc, h) => { if (doc.y + h > bottom(doc)) doc.addPage(); };
  function footer(doc, left) {
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      const y = doc.page.height - 40, m = doc.page.margins.left;
      doc.page.margins.bottom = 0;   // writing inside the bottom margin must not start a new page
      doc.font('R').fontSize(8).fillColor(MUTED).text(left, m, y, { width: W(doc) / 2, lineBreak: false })
        .text(`Page ${i + 1} of ${range.count}`, m + W(doc) / 2, y, { width: W(doc) / 2, align: 'right', lineBreak: false });
    }
  }
  // A simple table with wrapping cells, page breaks and a repeated header.
  function table(doc, cols, rows, { header = true, x0 = doc.page.margins.left, width = W(doc), size = 9 } = {}) {
    const total = cols.reduce((t, c) => t + (c.w || 1), 0), widths = cols.map((c) => ((c.w || 1) / total) * width), pad = 4;
    const drawRow = (cells, bold) => {
      doc.font(bold ? 'B' : 'R').fontSize(size);
      const hs = cells.map((c, i) => doc.heightOfString(String(c ?? ''), { width: widths[i] - pad * 2 }) + pad * 2);
      const h = Math.max(14, ...hs);
      if (doc.y + h > bottom(doc)) { doc.addPage(); if (header && !bold) drawRow(cols.map((c) => c.label), true); }
      const y = doc.y; let x = x0;
      if (bold) doc.rect(x0, y, width, h).fill('#f2f4f7');
      cells.forEach((c, i) => { doc.fillColor(bold ? MUTED : INK).font(bold ? 'B' : 'R').fontSize(size).text(String(c ?? ''), x + pad, y + pad, { width: widths[i] - pad * 2, align: cols[i].align || 'left' }); x += widths[i]; });
      doc.moveTo(x0, y + h).lineTo(x0 + width, y + h).lineWidth(0.5).strokeColor(LINE).stroke();
      doc.y = y + h; doc.x = x0;
    };
    if (header) drawRow(cols.map((c) => c.label), true);
    for (const r of rows) drawRow(r, false);
    doc.moveDown(0.6);
  }
  function subformTable(doc, def, appId, x, v) {
    const subs = (x.subFields || []).filter(Boolean);
    const rows = (Array.isArray(v) ? v : []).map((r) => subs.map((s) => text(def, appId, s, r[s.name])));
    if (!rows.length) { doc.font('I').fontSize(9).fillColor(MUTED).text('No rows'); doc.moveDown(0.4); return; }
    table(doc, subs.map((s) => ({ label: s.label, align: ['number', 'decimal', 'currency', 'formula'].includes(s.type) ? 'right' : 'left' })), rows);
  }
  function picture(doc, buf, maxH) {
    try { const img = doc.openImage(buf); const s = Math.min(1, maxH / img.height, (W(doc) * 0.6) / img.width); room(doc, img.height * s + 6); doc.image(img, doc.x, doc.y, { width: img.width * s }); doc.y += img.height * s + 6; return true; } catch { return false; }
  }
  // Every visible field as a label/value table (images, signatures and subforms drawn properly).
  function allFields(doc, def, appId, form, data) {
    for (const x of form.fields) {
      const v = data[x.name];
      if (['subform', 'image', 'signature'].includes(x.type) && v != null && v !== '' && !(Array.isArray(v) && !v.length)) {
        room(doc, 40); doc.font('B').fontSize(9).fillColor(MUTED).text(x.label); doc.moveDown(0.2); doc.fillColor(INK);
        if (x.type === 'subform') subformTable(doc, def, appId, x, v);
        else { const b = imageOf(x, v); if (!b || !picture(doc, b, x.type === 'signature' ? 70 : 180)) doc.font('R').fontSize(10).text(text(def, appId, x, v)); doc.moveDown(0.4); }
        continue;
      }
      const t = text(def, appId, x, v);
      doc.font('R').fontSize(10);
      const h = Math.max(doc.heightOfString(t || '–', { width: W(doc) * 0.68 }), 12) + 8;
      room(doc, h);
      const y = doc.y, m = doc.page.margins.left;
      doc.font('B').fontSize(9).fillColor(MUTED).text(x.label, m, y + 4, { width: W(doc) * 0.3 });
      doc.font('R').fontSize(10).fillColor(t ? INK : MUTED).text(t || '–', m + W(doc) * 0.32, y + 4, { width: W(doc) * 0.68 });
      doc.moveTo(m, y + h).lineTo(m + W(doc), y + h).lineWidth(0.5).strokeColor(LINE).stroke();
      doc.y = y + h; doc.x = m;
    }
    doc.moveDown(0.6);
  }
  // The sanitized rich-text subset → PDF text, with {{placeholders}}.
  const BLOCK = { special: '\u0001' };
  function richBody(doc, html, ctxv) {
    const tokens = html.split(/(<[^>]+>)/).filter((t) => t !== '');
    const st = { b: 0, i: 0, u: 0, code: 0, link: null, size: 10, lists: [] };
    // A paragraph's pieces of text are collected, then written together: pdfkit only moves down a line when a
    // "continued" text ends with real text, so writing piece by piece made lines overlap.
    let runs = [];
    const font = () => (st.b ? 'B' : st.i ? 'I' : 'R');
    const flush = () => {
      while (runs.length && !runs[runs.length - 1].t.replace(/\n/g, '').trim() && !runs[runs.length - 1].t.includes('\n')) runs.pop();
      if (!runs.length) return;
      const m = doc.page.margins.left;
      room(doc, Math.max(...runs.map((r) => r.size)) * 1.4);
      doc.x = m + runs[0].indent;
      // No position/width arguments here (pdfkit then drops links in continued text), and link: null on plain
      // pieces (otherwise a link carries over to the text after it).
      runs.forEach((r, i) => doc.font(r.font).fontSize(r.size).fillColor(r.link ? ACCENT : INK)
        .text(r.t, { continued: i < runs.length - 1, underline: r.u, link: r.link || null }));
      runs = []; doc.x = m;
    };
    const endLine = (gap = 0.35) => { flush(); doc.moveDown(gap); };
    const decode = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
    const indent = () => 16 * Math.max(0, st.lists.length - 1) + (st.lists.length ? 4 : 0);
    const write = (s) => {
      for (const part of s.split(/(\u0001[^\u0001]*\u0001)/)) {
        if (!part) continue;
        if (part[0] === BLOCK.special) { endLine(0.2); ctxv.block(part.slice(1, -1)); continue; }
        runs.push({ t: decode(part), font: font(), size: st.size, u: !!(st.u || st.link), link: st.link, indent: indent() });
      }
    };
    for (const t of tokens) {
      const m = /^<(\/?)([a-z0-9]+)[^>]*>$/i.exec(t);
      if (!m) { write(t); continue; }
      const close = !!m[1], tag = m[2].toLowerCase();
      if (tag === 'br') { if (runs.length) flush(); else doc.moveDown(0.6); continue; }   // a line break ends the line here
      if (['b', 'strong'].includes(tag)) st.b += close ? -1 : 1;
      else if (['i', 'em'].includes(tag)) st.i += close ? -1 : 1;
      else if (tag === 'u') st.u += close ? -1 : 1;
      else if (tag === 'a') st.link = close ? null : (/href="([^"]+)"/.exec(t)?.[1]?.replace(/&amp;/g, '&') || null);
      else if (['h2', 'h3', 'h4'].includes(tag)) { if (close) { st.size = 10; st.b--; endLine(0.4); } else { endLine(0.2); st.size = { h2: 16, h3: 13, h4: 11 }[tag]; st.b++; } }
      else if (['ul', 'ol'].includes(tag)) { if (close) { st.lists.pop(); endLine(0.2); } else { endLine(0.1); st.lists.push({ ol: tag === 'ol', n: 0 }); } }
      else if (tag === 'li') { if (close) endLine(0.1); else { const l = st.lists[st.lists.length - 1] || { ol: false, n: 0 }; l.n++; write('    '.repeat(Math.max(0, st.lists.length - 1)) + (l.ol ? `${l.n}. ` : '•  ')); } }
      else if (['p', 'div', 'blockquote', 'pre'].includes(tag)) { if (close) endLine(); }
    }
    endLine();
  }
  function renderRecord(doc, def, appId, form, rec, tpl) {
    const data = rec.data, title = text(def, appId, form.fields[0] || {}, data[form.fields[0]?.name]) || rec.id;
    const fill = (s) => String(s || '').replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, k) => {
      if (k === '_app') return def.name || ''; if (k === '_form') return form.name; if (k === '_id') return rec.id; if (k === '_date') return new Date().toLocaleDateString('en-GB');
      const x = form.fields.find((f) => f.name === k); return x ? text(def, appId, x, data[x.name]) : '';
    });
    if (!tpl) {
      doc.font('B').fontSize(18).fillColor(INK).text(form.name); doc.font('R').fontSize(11).fillColor(MUTED).text(title); doc.moveDown(0.8);
      allFields(doc, def, appId, form, data); return;
    }
    if (tpl.title) { doc.font('B').fontSize(18).fillColor(INK).text(fill(tpl.title)); doc.moveDown(0.6); }
    const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const body = Rich.sanitize(tpl.body || '{{_all}}').replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, k) => {
      if (k === '_all') return '\u0001_all\u0001';
      const x = form.fields.find((f) => f.name === k);
      if (x && ['subform', 'image', 'signature'].includes(x.type)) return `\u0001${k}\u0001`;
      return esc(fill(`{{${k}}}`)).replace(/\n/g, '<br>');
    });
    richBody(doc, body, { block: (k) => {
      if (k === '_all') return allFields(doc, def, appId, form, data);
      const x = form.fields.find((f) => f.name === k); if (!x) return; const v = data[x.name];
      if (x.type === 'subform') subformTable(doc, def, appId, x, v);
      else { const b = imageOf(x, v); if (b) picture(doc, b, x.type === 'signature' ? 70 : 220); }
    } });
  }
  const toBuffer = (doc) => new Promise((ok, fail) => { const c = []; doc.on('data', (d) => c.push(d)); doc.on('end', () => ok(Buffer.concat(c))); doc.on('error', fail); doc.end(); });
  const fileName = (s) => String(s || 'document').replace(/[^\w .-]+/g, '_').trim().slice(0, 80) || 'document';

  // A record as a PDF. `me` null = system (workflow email attachments): the builder chose to send it.
  async function recordPdf(appId, formId, recordId, templateId, me) {
    const row = ctx.liveRow(db.prepare('SELECT * FROM apps WHERE id = ?').get(appId), me); if (!row) throw new HttpError(404, 'App not found');
    const def = { ...JSON.parse(row.definition), id: row.id, name: row.name };
    const form = (def.forms || []).find((f) => f.id === formId || f.name === formId); if (!form) throw new HttpError(404, 'Form not found');
    const r = db.prepare('SELECT * FROM records WHERE id = ? AND app_id = ? AND form_id = ?').get(String(recordId), appId, form.id);
    const p = ctx.perms.policy(me, def, appId, form.id);
    if (!r || (me && !ctx.perms.canSee(p, me, r))) throw new HttpError(404, 'Record not found');
    const rec = ctx.recOut(r); rec.data = ctx.perms.strip(p, rec.data);
    const viewForm = p.full ? form : { ...form, fields: form.fields.filter((x) => !p.hidden.has(x.name)) };
    const tpl = templateId && templateId !== 'default' ? (def.templates || []).find((t) => t.id === templateId && t.formId === form.id) : null;
    if (templateId && templateId !== 'default' && !tpl) throw new HttpError(404, 'Template not found');
    const doc = newDoc({ pageSize: tpl?.pageSize, landscape: tpl?.landscape, title: `${form.name} – ${rec.id}` });
    renderRecord(doc, def, appId, viewForm, rec, tpl);
    footer(doc, `${def.name} · ${form.name} · ${new Date().toLocaleString('en-GB')}`);
    const t0 = viewForm.fields[0] ? text(def, appId, viewForm.fields[0], rec.data[viewForm.fields[0].name]) : '';
    return { buffer: await toBuffer(doc), name: fileName(`${tpl?.name || form.name} ${t0 || rec.id}`) + '.pdf' };
  }
  ctx.recordPdf = recordPdf;
  // Email attachments (see the mail sender in server.js): [{ kind: 'record-pdf', formId, recordId, template }]
  ctx.emailAttachments = async (appId, attach) => {
    const out = [];
    for (const a of [].concat(attach || []).slice(0, 5)) if (a?.kind === 'record-pdf') { const p = await recordPdf(appId, a.formId, a.recordId, a.template, null); out.push({ filename: p.name, content: p.buffer, contentType: 'application/pdf' }); }
    return out;
  };

  async function handle(req, res, parts, url, me) {
    if (parts[0] !== 'api' || parts[1] !== 'apps' || parts[3] !== 'forms') return false;
    const isRec = parts[5] === 'records' && parts[7] === 'pdf' && parts.length === 8 && req.method === 'GET';
    const isTable = parts[5] === 'pdf-table' && parts.length === 6 && req.method === 'POST';
    if (!isRec && !isTable) return false;
    if (!me) throw new HttpError(401, 'Not signed in');
    need(me.role !== 'portal' && ctx.canSeeApp(me, parts[2]), 'You do not have access to this app');
    if (isRec) {
      const p = await recordPdf(parts[2], parts[4], parts[6], url.searchParams.get('template'), me);
      res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': p.buffer.length, 'Cache-Control': 'no-store',
        'Content-Disposition': `${url.searchParams.get('download') ? 'attachment' : 'inline'}; filename="${p.name}"` });
      return res.end(p.buffer), true;
    }
    // report table
    const row = ctx.liveRow(db.prepare('SELECT * FROM apps WHERE id = ?').get(parts[2]), me); if (!row) throw new HttpError(404, 'App not found');
    const def = { ...JSON.parse(row.definition), id: row.id, name: row.name };
    const form = (def.forms || []).find((f) => f.id === parts[4]); if (!form) throw new HttpError(404, 'Form not found');
    const b = await readBody(req);
    const p = ctx.perms.policy(me, def, def.id, form.id);
    const cols = form.fields.filter((x) => (!b.columns?.length || b.columns.includes(x.name)) && (p.full || !p.hidden.has(x.name)) && !['signature', 'image'].includes(x.type)).slice(0, 12);
    const num = (x) => ['number', 'decimal', 'currency', 'formula'].includes(x.type);
    const q = ctx.query.runQuery(def, form, me, { filters: b.filters, quick: b.quick, search: b.search, sort: b.sort, limit: 5000, totals: cols.filter(num).map((x) => x.name) });
    const doc = newDoc({ landscape: cols.length > 5, title: String(b.title || form.name) });
    doc.font('B').fontSize(16).fillColor(INK).text(String(b.title || form.name).slice(0, 120));
    doc.font('R').fontSize(9).fillColor(MUTED).text(`${q.total.toLocaleString('en-GB')} record${q.total === 1 ? '' : 's'}${q.total > q.records.length ? ` – first ${q.records.length.toLocaleString('en-GB')} shown` : ''} · ${new Date().toLocaleString('en-GB')}`);
    doc.moveDown(0.6);
    const rows = q.records.map((r) => cols.map((x) => text(def, def.id, x, r.data[x.name])));
    const sums = cols.map((x) => (num(x) && q.totals?.[x.name] != null ? q.totals[x.name] : null));   // over every matching record
    if (sums.some((s) => s != null) && q.records.length) rows.push(cols.map((x, i) => (sums[i] != null ? (x.type === 'currency' ? money(sums[i], def) : sums[i].toLocaleString('en-GB')) : i === 0 ? 'Total' : '')));
    table(doc, cols.map((x) => ({ label: x.label, align: num(x) ? 'right' : 'left', w: x.type === 'textarea' || x.type === 'richtext' ? 2 : 1 })), rows);
    footer(doc, `${def.name} · ${form.name}`);
    const buf = await toBuffer(doc);
    res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': buf.length, 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="${fileName(b.title || form.name)}.pdf"` });
    return res.end(buf), true;
  }
  return { handle, recordPdf };
};
