/* Les Jardins d’Assiya — repérer les arbres sur la photo aérienne, pour les planter en relief là où ils sont vraiment.
 * Calcul seul, sans dessin : il est vérifié par backend/test/reperer.test.js. Réglé sur des tuiles de Marrakech
 * (oliveraies de Tassoultant, Agdal, Palmeraie, Hivernage) et contre les faux arbres (ombres et bitume de la médina). */

/** Moyenne sur un carré de côté 2r + 1, bords repliés. */
function flou(a, n, r) {
  const b = new Float32Array(a.length), c = new Float32Array(a.length), k = 1 / (2 * r + 1);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { let s = 0; for (let d = -r; d <= r; d++) s += a[y * n + Math.min(n - 1, Math.max(0, x + d))]; b[y * n + x] = s * k; }
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { let s = 0; for (let d = -r; d <= r; d++) s += b[Math.min(n - 1, Math.max(0, y + d)) * n + x]; c[y * n + x] = s * k; }
  return c;
}

/** px = pixels RGBA d'une image carrée de côté n, à environ 1 m par pixel. Un arbre est un creux de luminance dans la
 *  végétation (le vert domine nettement), plus sombre que son entourage : un champ uni n'en donne pas.
 *  Renvoie, à la suite pour chaque arbre : x, y (pixels), rayon (pixels), rouge, vert, bleu (0 à 255). */
export function reperer(px, n) {
  const N = n * n, lum = new Float32Array(N), veg = new Float32Array(N), arbres = [];
  for (let i = 0, o = 0; i < N; i++, o += 4) {
    const r = px[o], g = px[o + 1], b = px[o + 2], l = 0.3 * r + 0.59 * g + 0.11 * b;
    lum[i] = l;
    veg[i] = Math.min(1, Math.max(0, ((g - Math.max(r, b)) / (g + 20) - 0.1) * 10)) * Math.min(1, Math.max(0, (115 - l) / 20));
  }
  const l3 = flou(lum, n, 1), l9 = flou(lum, n, 4), v3 = flou(veg, n, 1), v5 = flou(veg, n, 2);
  for (let y = 2; y < n - 2; y++) for (let x = 2; x < n - 2; x++) {
    const i = y * n + x, s = l3[i];
    if (v3[i] < 0.5 || l9[i] - s < 5) continue;
    let creux = true;
    for (let dy = -2; dy <= 2 && creux; dy++) for (let dx = -2; dx <= 2; dx++) {
      const j = i + dy * n + dx;
      if (j !== i && (l3[j] < s || (l3[j] === s && j < i))) { creux = false; break; }
    }
    if (!creux) continue;
    let r = 0, g = 0, b = 0;                           // la teinte de la couronne : moyenne des neuf pixels du creux
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const o = (i + dy * n + dx) * 4; r += px[o]; g += px[o + 1]; b += px[o + 2]; }
    arbres.push(x + 0.5, y + 0.5, 1.3 + 1.7 * v5[i], r / 9, g / 9, b / 9);
  }
  return arbres;
}
