'use strict';

/* Repérage des arbres sur la photo aérienne (frontend/js/reperer.js) : il trouve les couronnes, pas les ombres ni les champs. */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const module_ = import(pathToFileURL(path.join(__dirname, '../../frontend/js/reperer.js')));

/** Image de côté n, d'une teinte unie, avec des disques posés dessus. */
function image(n, fond, disques = []) {
  const px = new Uint8ClampedArray(n * n * 4);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    let c = fond;
    for (const [cx, cy, r, teinte] of disques) if (Math.hypot(x + 0.5 - cx, y + 0.5 - cy) < r) c = teinte;
    px.set([...c, 255], (y * n + x) * 4);
  }
  return px;
}
const TERRE = [141, 117, 89], COURONNE = [26, 45, 30];

test('deux oliviers sur la terre : deux arbres, à leur place', async () => {
  const { reperer } = await module_;
  const a = reperer(image(32, TERRE, [[9, 10, 3, COURONNE], [22, 20, 3, COURONNE]]), 32);
  assert.equal(a.length, 12);
  for (const [k, cx, cy] of [[0, 9, 10], [6, 22, 20]]) {
    assert.ok(Math.hypot(a[k] - cx, a[k + 1] - cy) < 1.6, `arbre à ${a[k]}, ${a[k + 1]}`);
    assert.ok(a[k + 2] > 1.3 && a[k + 2] <= 3, 'rayon plausible');
    assert.ok(a[k + 4] > a[k + 3] && a[k + 4] > a[k + 5], 'teinte verte');
  }
});

test('ni les ombres, ni le bitume, ni un champ uni ne donnent d’arbres', async () => {
  const { reperer } = await module_;
  assert.equal(reperer(image(32, TERRE, [[12, 12, 4, [45, 46, 55]], [22, 22, 3, [62, 66, 63]]]), 32).length, 0);   // ombre bleutée, bitume
  assert.equal(reperer(image(32, [60, 95, 50]), 32).length, 0);                                                      // luzerne
});
