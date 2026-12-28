'use strict';

/** Inserting text snippets (public/js/snippets.js), without a DOM. */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'snippets.js')).href);

test('insertSnippet: at the end on its own line, at the cursor, or instead of the selection', async () => {
  const { insertSnippet } = await load();
  assert.deepEqual(insertSnippet('', 'New'), { value: 'New', cursor: 3 });
  assert.deepEqual(insertSnippet('Old', 'New'), { value: 'Old\nNew', cursor: 7 });
  assert.deepEqual(insertSnippet('Old\n', 'New'), { value: 'Old\nNew', cursor: 7 });
  assert.deepEqual(insertSnippet('Old', 'New', 3, 3), { value: 'Old\nNew', cursor: 7 }, 'two snippets one after the other');
  assert.deepEqual(insertSnippet('ab', 'X', 1, 1), { value: 'aXb', cursor: 2 });
  assert.deepEqual(insertSnippet('ab', 'X', 0, 2), { value: 'X', cursor: 1 });
  assert.deepEqual(insertSnippet('ab', '$&', 0, 0), { value: '$&ab', cursor: 2 }, 'no replacement patterns');
});

test('snippetLabel: only matching snippets, names escaped, plain label without any', async () => {
  const { snippetLabel } = await load();
  const snippets = [
    { id: 1, name: '<b>any</b>', body: 'a', field: '' },
    { id: 2, name: 'terms', body: 'b', field: 'terms' },
    { id: 3, name: 'mail', body: 'c', field: 'mail' },
  ];
  const out = String(snippetLabel({ id: 'f-terms', label: 'Terms', field: 'terms', snippets }));
  assert.match(out, /value="1">&lt;b&gt;any/);
  assert.match(out, /value="2">terms/);
  assert.doesNotMatch(out, /value="3"/);
  assert.equal(String(snippetLabel({ id: 'x', label: 'Notes', field: 'notes', snippets: [snippets[2]] })), '<label for="x">Notes</label>');
});
