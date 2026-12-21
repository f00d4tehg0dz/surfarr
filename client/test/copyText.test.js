// Copying on http:// (no navigator.clipboard), on https, and when both refuse
import test from 'node:test';
import assert from 'node:assert/strict';
import { copyText } from '../src/components/shared/copyText.js';

// Just enough of a document for the fallback
function fakeDocument(copies) {
  const body = { children: [], appendChild(el) { this.children.push(el); }, removeChild(el) { this.children = this.children.filter((c) => c !== el); } };
  const doc = {
    body,
    activeElement: null,
    copied: null,
    createElement() {
      return { value: '', style: {}, setAttribute() {}, focus() {}, select() {}, setSelectionRange() {} };
    },
    execCommand(cmd) {
      if (cmd !== 'copy' || !copies) return false;
      doc.copied = body.children[0].value;
      return true;
    },
  };
  return doc;
}

test('on http:// (no clipboard API) the text is copied the older way', async () => {
  const doc = fakeDocument(true);
  assert.equal(await copyText('http://192.168.1.50:8888', doc, {}, false), true);
  assert.equal(doc.copied, 'http://192.168.1.50:8888');
  assert.equal(doc.body.children.length, 0, 'the hidden box is gone again');
});

test('a clipboard API on a page that is not secure is not trusted', async () => {
  const doc = fakeDocument(true);
  let used = false;
  const nav = { clipboard: { writeText: async () => { used = true; } } };
  assert.equal(await copyText('x', doc, nav, false), true);
  assert.equal(used, false);
});

test('on https the clipboard API is used, and its refusal falls back', async () => {
  let wrote = null;
  const doc = fakeDocument(false);
  assert.equal(await copyText('abc', doc, { clipboard: { writeText: async (t) => { wrote = t; } } }, true), true);
  assert.equal(wrote, 'abc');
  const doc2 = fakeDocument(true);
  assert.equal(await copyText('def', doc2, { clipboard: { writeText: async () => { throw new Error('denied'); } } }, true), true);
  assert.equal(doc2.copied, 'def');
});

test('when nothing works it says so, so the address can be selected by hand', async () => {
  assert.equal(await copyText('x', fakeDocument(false), {}, false), false);
  assert.equal(await copyText('x', null, null, false), false);
});
