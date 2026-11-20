// Feature #29 – the generator's safety nets, without a model: cleaning sample data so the app always saves,
// and keeping forms a change request didn't ask to remove.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const g = require('../generator.js');

const spec = (extra = {}) => ({
  name: 'CRM', forms: [
    { name: 'Companies', fields: [{ label: 'Name', name: 'Name', type: 'text', required: true }, { label: 'Website', name: 'Website', type: 'url' }, { label: 'Email', name: 'Email', type: 'email' }] },
    { name: 'Deals', fields: [{ label: 'Title', name: 'Title', type: 'text', required: true }, { label: 'Company', name: 'Company', type: 'lookup', lookupForm: 'Companies' }] }],
  reports: [{ name: 'All deals', form: 'Deals', type: 'table' }], workflows: [], dashboard: [],
  sampleRecords: [
    { form: 'Companies', values: [{ field: 'Name', value: 'Acme' }, { field: 'Website', value: 'www.acme.com' }, { field: 'Email', value: 'sales@acme.com' }] },
    { form: 'Companies', values: [{ field: 'Name', value: 'Globex' }, { field: 'Website', value: 'not a site' }, { field: 'Email', value: 'nope' }] },
    { form: 'Companies', values: [{ field: 'Website', value: 'https://x.example' }] },
    { form: 'Deals', values: [{ field: 'Title', value: 'Big one' }, { field: 'Company', value: 'acme' }] }],
  ...extra,
});

test('#29 sample data is cleaned to the server’s rules', () => {
  const { app, notes } = g.buildApp(spec(), () => {});
  const comp = app.forms.find((f) => f.name === 'Companies'), deals = app.forms.find((f) => f.name === 'Deals');
  const recs = app.records[comp.id];
  assert.equal(recs.length, 2, 'the record without its mandatory Name is skipped');
  assert.equal(recs[0].data.Website, 'https://www.acme.com', 'https:// added');
  assert.equal(recs[1].data.Website, '', 'not a web address → left empty');
  assert.equal(recs[1].data.Email, '', 'not an email → left empty');
  assert.ok(notes.some((n) => /Skipped sample records with a missing mandatory value: Companies \(no Name\)/.test(n)));
  assert.equal(app.records[deals.id][0].data.Company, recs[0].id, 'lookups still resolve by name');
});

test('#29 a change that drops a form by accident gets it back; asking to remove one is respected', () => {
  const previous = { prompt: 'crm', spec: spec() };
  const changed = spec({ forms: [spec().forms[0]], reports: [], sampleRecords: spec().sampleRecords.filter((s) => s.form === 'Companies') });
  const fixed = g.restoreDropped(changed, previous, 'Add a phone field to companies');
  assert.deepEqual(fixed.forms.map((f) => f.name), ['Companies', 'Deals']);
  assert.equal(fixed.reports.length, 1); assert.ok(fixed.sampleRecords.some((s) => s.form === 'Deals'));
  const removed = g.restoreDropped(changed, previous, 'Remove the deals form');
  assert.deepEqual(removed.forms.map((f) => f.name), ['Companies']);
  const same = spec();
  assert.equal(g.restoreDropped(same, previous, 'Add a phone field'), same, 'nothing dropped → the spec is returned as it is');
});
