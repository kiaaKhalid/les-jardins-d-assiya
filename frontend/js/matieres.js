/* Les Jardins d’Assiya — matières : textures calculées (aucune image à télécharger) et réglage de chaque matière de la scène Blender.
 * Les modèles portent des UV en mètres (outils/exporter-blender.py) : une texture qui couvre 1,6 m se répète tous les 1,6 m. */
import * as THREE from '../vendor/three/three.module.min.js';
import { CIEL_GLSL } from './ciel.js';

// ---------------------------------------------------------------- bruit périodique : les textures se répètent sans raccord
function treillis(nx, ny, graine) {
  const g = new Float32Array(nx * ny);
  let s = (graine * 2654435761) >>> 0;
  for (let i = 0; i < g.length; i++) { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; g[i] = s / 4294967296; }
  return g;
}

/** Bruit fractal de T × T pixels ; px et py = nombre de mailles de la première octave (px ≠ py étire le bruit en fibres). */
function champ(T, px, py, octaves, graine) {
  const out = new Float32Array(T * T);
  let amp = 0.5, somme = 0;
  for (let o = 0; o < octaves; o++) {
    const nx = px << o, ny = py << o;
    if (nx > T || ny > T) break;
    const g = treillis(nx, ny, graine + o * 7919), fx = nx / T, fy = ny / T;
    for (let y = 0; y < T; y++) {
      const v = y * fy, yi = v | 0, ty = v - yi, sy = ty * ty * (3 - 2 * ty), y0 = (yi % ny) * nx, y1 = ((yi + 1) % ny) * nx;
      for (let x = 0; x < T; x++) {
        const u = x * fx, xi = u | 0, tx = u - xi, sx = tx * tx * (3 - 2 * tx), x0 = xi % nx, x1 = (xi + 1) % nx;
        const a = g[y0 + x0], b = g[y0 + x1], c = g[y1 + x0], d = g[y1 + x1];
        out[y * T + x] += amp * (a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy);
      }
    }
    somme += amp; amp *= 0.5;
  }
  for (let i = 0; i < out.length; i++) out[i] /= somme;
  return out;
}

const borne = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const lisse = (a, b, x) => { const t = borne((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const melange = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** Peint une texture : pixel(x, y, i) rend [r, v, b, relief] (couleurs 0-255 en sRGB, relief 0-1). */
function peindre(T, pixel) {
  const toile = () => { const c = document.createElement('canvas'); c.width = c.height = T; return c; };
  const cc = toile(), cr = toile(), xc = cc.getContext('2d'), xr = cr.getContext('2d');
  const ic = xc.createImageData(T, T), ir = xr.createImageData(T, T);
  for (let y = 0, i = 0; y < T; y++) {
    for (let x = 0; x < T; x++, i++) {
      const p = pixel(x, y, i), k = i * 4, h = borne(p[3]) * 255;
      ic.data[k] = p[0]; ic.data[k + 1] = p[1]; ic.data[k + 2] = p[2]; ic.data[k + 3] = 255;
      ir.data[k] = ir.data[k + 1] = ir.data[k + 2] = h; ir.data[k + 3] = 255;
    }
  }
  xc.putImageData(ic, 0, 0); xr.putImageData(ir, 0, 0);
  return [cc, cr];
}

// ---------------------------------------------------------------- les textures : taille en pixels, largeur couverte en mètres
const RECETTES = {
  // Marbre Volubilis strié : bandes de 40 cm, joint creux de 6 mm (book d'exécution, façade principale)
  travertin: { T: 1024, m: 1.6, f(T) {
    const stries = champ(T, 2, 128, 3, 11), nuage = champ(T, 4, 4, 4, 12), pores = champ(T, 64, 256, 2, 13);
    const bande = T / 4, joint = Math.max(2, Math.round(T * 0.006 / 1.6));
    return (x, y, i) => {
      const dy = y % bande, j = dy < joint ? 1 : 0, rang = (y / bande) | 0;
      const s = stries[i], n = nuage[(i + rang * 311 * T) % (T * T)], p = lisse(0.74, 0.8, pores[i]);
      let c = melange([228, 217, 198], [244, 237, 224], borne(0.15 + 0.9 * n + 0.35 * (s - 0.5)));
      c = melange(c, [198, 183, 160], 0.3 * p + 0.22 * lisse(0.6, 0.75, s));
      if (j) c = [140, 128, 110];
      return [c[0], c[1], c[2], j ? 0 : 0.8 + 0.2 * s - 0.35 * p];
    };
  } },
  // Enduit monocouche (Jotun S1010-Y30R) : beige chaud, grain fin
  enduit: { T: 512, m: 2.0, f(T) {
    const nuage = champ(T, 3, 3, 4, 21), grain = champ(T, 128, 128, 2, 22);
    return (x, y, i) => { const c = melange([207, 181, 151], [227, 204, 177], borne(nuage[i] * 1.3 - 0.15)); const g = (grain[i] - 0.5) * 10; return [c[0] + g, c[1] + g, c[2] + g, grain[i]]; };
  } },
  // Bardage composite brun : fil du bois dans la hauteur
  bois: { T: 512, m: 0.8, f(T) {
    const fil = champ(T, 64, 2, 3, 31), teinte = champ(T, 8, 1, 2, 32), noeud = champ(T, 6, 3, 3, 33);
    return (x, y, i) => { const t = borne(0.15 + 0.55 * fil[i] + 0.45 * teinte[i]); const c = melange([122, 80, 48], [178, 126, 80], t); const o = lisse(0.7, 0.78, noeud[i]) * 0.25; return [c[0] * (1 - o), c[1] * (1 - o), c[2] * (1 - o), 0.5 + 0.5 * fil[i]]; };
  } },
  // Deck de piscine : lames de 14 cm, joint sombre
  deck: { T: 512, m: 0.56, f(T) {
    const fil = champ(T, 2, 64, 3, 41), lame = T / 4;
    return (x, y, i) => {
      const dy = y % lame, bord = dy < 3 ? 1 : 0, rang = (y / lame) | 0, t = borne(0.2 + 0.6 * fil[(i + rang * 977) % (T * T)] + ((rang * 37) % 5) * 0.05);
      const c = bord ? [58, 40, 28] : melange([132, 88, 54], [176, 124, 80], t);
      return [c[0], c[1], c[2], bord ? 0 : 0.8 + 0.2 * fil[i]];
    };
  } },
  // Dallage en pierre claire : dalles de 60 cm
  dalle: { T: 512, m: 1.2, f(T) {
    const nuage = champ(T, 4, 4, 4, 51), grain = champ(T, 96, 96, 2, 52), d = T / 2;
    return (x, y, i) => {
      const j = (x % d) < 2 || (y % d) < 2, id = ((x / d) | 0) + 2 * ((y / d) | 0);
      const c = melange([214, 204, 186], [236, 228, 213], borne(nuage[(i + id * 5003) % (T * T)] * 1.2 - 0.1 + (id % 3) * 0.06));
      const g = (grain[i] - 0.5) * 8;
      return j ? [150, 140, 124, 0] : [c[0] + g, c[1] + g, c[2] + g, 0.85 + 0.15 * grain[i]];
    };
  } },
  // Pavés du trottoir : 10 × 20 cm, pose à joints décalés
  pave: { T: 512, m: 0.8, f(T) {
    const grain = champ(T, 96, 96, 2, 61), L = T / 4, H = T / 8;
    return (x, y, i) => {
      const rang = (y / H) | 0, xx = (x + (rang % 2) * L / 2) % T, col = (xx / L) | 0, j = (xx % L) < 2 || (y % H) < 2;
      const h = ((rang * 73 + col * 151) % 17) / 17, c = melange([172, 146, 128], [201, 178, 160], h), g = (grain[i] - 0.5) * 14;
      return j ? [146, 132, 118, 0] : [c[0] + g, c[1] + g, c[2] + g, 0.75 + 0.25 * grain[i]];
    };
  } },
  asphalte: { T: 512, m: 2.0, f(T) {
    const grain = champ(T, 128, 128, 2, 71), nuage = champ(T, 4, 4, 3, 72);
    return (x, y, i) => { const b = 58 + 14 * nuage[i], g = lisse(0.62, 0.8, grain[i]) * 30; return [b + g, b + g, b + g, grain[i]]; };
  } },
  gazon: { T: 1024, m: 2.4, f(T) {
    const brins = champ(T, 96, 192, 3, 81), touffes = champ(T, 12, 12, 4, 82), sec = champ(T, 5, 5, 3, 83);
    return (x, y, i) => {
      const t = borne(0.1 + 0.65 * brins[i] + 0.4 * touffes[i]);
      let c = melange([44, 84, 26], [116, 160, 54], t);
      c = melange(c, [150, 160, 84], lisse(0.66, 0.9, sec[i]) * 0.3);
      return [c[0], c[1], c[2], brins[i]];
    };
  } },
  // Mosaïque de piscine : carreaux de 2,5 cm
  mosaique: { T: 256, m: 0.4, f(T) {
    const d = T / 16;
    return (x, y) => { const j = (x % d) < 1 || (y % d) < 1, h = ((((x / d) | 0) * 57 + ((y / d) | 0) * 131) % 23) / 23, c = melange([70, 196, 208], [128, 226, 228], h); return j ? [200, 232, 232, 0] : [c[0], c[1], c[2], 1]; };
  } },
  marbreClair: { T: 512, m: 2.4, f(T) {
    const veine = champ(T, 3, 3, 5, 91), nuage = champ(T, 2, 2, 3, 92);
    return (x, y, i) => { const v = 1 - lisse(0, 0.035, Math.abs(veine[i] - 0.5)), c = melange([238, 234, 226], [222, 216, 206], nuage[i]); const k = 1 - 0.3 * v; return [c[0] * k, c[1] * k, c[2] * k, 1]; };
  } },
  marbreNoir: { T: 512, m: 2.0, f(T) {
    const veine = champ(T, 3, 3, 5, 95);
    return (x, y, i) => { const v = 1 - lisse(0, 0.014, Math.abs(veine[i] - 0.5)), b = 18 + 190 * v * v; return [b, b, b + 2, 1]; };
  } },
  // Mur en moellons de l'entrée : pierres irrégulières, joints clairs
  pierre: { T: 512, m: 1.6, f(T) {
    const n = 7, pts = treillis(n * 2, n, 101), grain = champ(T, 64, 64, 3, 102), c = T / n;
    return (x, y, i) => {
      const cx = (x / c) | 0, cy = (y / c) | 0;
      let d1 = 1e9, d2 = 1e9, id = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const gx = cx + dx, gy = cy + dy, k = (((gy % n) + n) % n) * n * 2 + (((gx % n) + n) % n) * 2;
        const px = (gx + 0.15 + 0.7 * pts[k]) * c - x, py = (gy + 0.15 + 0.7 * pts[k + 1]) * c * 0.62 - y * 0.62, d = px * px + py * py;
        if (d < d1) { d2 = d1; d1 = d; id = k; } else if (d < d2) d2 = d;
      }
      const bord = lisse(0, 5.5, Math.sqrt(d2) - Math.sqrt(d1)), h = (id * 0.618) % 1, g = (grain[i] - 0.5) * 30;
      const p = melange(melange([168, 138, 100], [214, 190, 150], h), [150, 124, 96], ((id * 7) % 5) / 12), m = [212, 200, 180];
      const col = melange(m, p, bord);
      return [col[0] + g * bord, col[1] + g * bord, col[2] + g * bord, 0.25 + 0.75 * bord];
    };
  } },
  terre: { T: 512, m: 6.0, f(T) {
    const nuage = champ(T, 4, 4, 5, 111), grain = champ(T, 128, 128, 2, 112);
    return (x, y, i) => { const c = melange([182, 150, 118], [214, 186, 154], nuage[i]), g = (grain[i] - 0.5) * 22; return [c[0] + g, c[1] + g, c[2] + g, grain[i]]; };
  } },
  terreau: { T: 256, m: 1.0, f(T) {
    const grain = champ(T, 48, 48, 3, 121);
    return (x, y, i) => { const c = melange([62, 48, 38], [108, 88, 70], grain[i]); return [c[0], c[1], c[2], grain[i]]; };
  } },
  // Stipe de palmier : cicatrices des palmes, en anneaux
  tronc: { T: 256, m: 0.5, f(T) {
    const grain = champ(T, 32, 32, 3, 131), d = T / 6;
    return (x, y, i) => {
      const rang = (y / d) | 0, dy = (y % d) / d, xx = ((x + (rang % 2) * d * 0.5) % d) / d, losange = Math.abs(xx - 0.5) * 0.8 + dy;
      const t = borne(1.2 - losange - 0.4 * grain[i]), c = melange([88, 70, 54], [176, 152, 124], t);
      return [c[0], c[1], c[2], t];
    };
  } },
  ecorce: { T: 256, m: 0.7, f(T) {
    const fil = champ(T, 32, 3, 4, 141);
    return (x, y, i) => { const c = melange([78, 64, 50], [150, 132, 110], fil[i]); return [c[0], c[1], c[2], fil[i]]; };
  } },
  osier: { T: 128, m: 0.12, f(T) {
    return (x, y) => { const a = (((x * 8 / T) | 0) + ((y * 8 / T) | 0)) % 2, c = a ? [150, 112, 74] : [112, 80, 50]; return [c[0], c[1], c[2], a]; };
  } },
  piedDePoule: { T: 128, m: 0.16, f(T) {
    return (x, y) => { const a = (((x * 8 / T) | 0) + ((y * 8 / T) | 0)) % 2, v = a ? 228 : 36; return [v, v, v, 0.5]; };
  } },
};

// ---------------------------------------------------------------- retouches de shader, gardées quand on clone une matière
/** Ajoute une retouche (cle unique) : fn(shader) modifie le programme de la matière. */
export function retoucher(matiere, cle, fn) {
  matiere.retouches = (matiere.retouches || []).filter((r) => r.cle !== cle).concat({ cle, fn });
  matiere.onBeforeCompile = (shader) => { for (const r of matiere.retouches) r.fn(shader); };
  matiere.customProgramCacheKey = () => matiere.retouches.map((r) => r.cle).join('|');
  matiere.needsUpdate = true;
  return matiere;
}
export function cloner(matiere) {
  const c = matiere.clone();
  for (const r of matiere.retouches || []) retoucher(c, r.cle, r.fn);
  return c;
}

export function creerMatieres(renderer, cielUniformes) {
  const anisotropie = Math.min(16, renderer.capabilities.getMaxAnisotropy());
  const temps = { value: 0 };
  const lueur = { value: 0 };       // 0 le jour, 1 le soir : éclairages allumés
  const textures = {};
  const tex = (nom) => {
    if (!textures[nom]) {
      const r = RECETTES[nom], [cc, cr] = peindre(r.T, r.f(r.T));
      const faire = (toile, couleur) => { const t = new THREE.CanvasTexture(toile); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(1 / r.m, 1 / r.m); t.anisotropy = anisotropie; t.colorSpace = couleur ? THREE.SRGBColorSpace : THREE.NoColorSpace; return t; };
      textures[nom] = { map: faire(cc, true), bumpMap: faire(cr, false) };
    }
    return textures[nom];
  };

  // Grandes surfaces : une seconde lecture du bruit, très étirée, casse la répétition visible de haut.
  const variation = (() => { const T = 256, n = champ(T, 4, 4, 5, 7), [, cr] = peindre(T, (x, y, i) => [0, 0, 0, n[i]]); const t = new THREE.CanvasTexture(cr); t.wrapS = t.wrapT = THREE.RepeatWrapping; return t; })();
  const varier = (m, force, pas) => retoucher(m, `varier${force}-${pas}`, (s) => {
    s.uniforms.uVariation = { value: variation };
    s.fragmentShader = 'uniform sampler2D uVariation;\n' + s.fragmentShader.replace('#include <map_fragment>',
      `#include <map_fragment>\n#ifdef USE_MAP\n diffuseColor.rgb *= ${(1 - force).toFixed(3)} + ${(2 * force).toFixed(3)} * texture2D(uVariation, vMapUv * ${pas.toFixed(4)}).r;\n#endif`);
  });

  // campagne autour du domaine : terre ocre et plaques d'herbe sèche, à grande échelle
  const paysage = (m) => retoucher(m, 'paysage', (s) => {
    s.uniforms.uVariation = { value: variation };
    s.fragmentShader = 'uniform sampler2D uVariation;\n' + s.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
      float g1 = texture2D(uVariation, vMapUv * 0.004).r, g2 = texture2D(uVariation, vMapUv * 0.021 + 0.37).r, g3 = texture2D(uVariation, vMapUv * 0.13 + 0.11).r;
      vec3 sol = diffuseColor.rgb * vec3(0.86, 0.74, 0.56) * (0.82 + 0.36 * g2);
      vec3 pre = vec3(0.34, 0.36, 0.15) * (0.75 + 0.5 * g3);
      // de très haut, la plaine du Haouz : ocre rose, l'herbe sèche s'efface et de grandes nappes cassent la répétition
      float haut = smoothstep(150.0, 2500.0, cameraPosition.y), nappe = texture2D(uVariation, vMapUv * 0.00037 + 0.61).r;
      sol = mix(sol, sol * vec3(1.12, 0.98, 0.9) * (0.86 + 0.3 * nappe), haut);
      diffuseColor.rgb = mix(sol, pre, mix(0.25 + 0.5 * smoothstep(0.3, 0.7, g1 * 0.5 + g2 * 0.5), 0.3 * smoothstep(0.45, 0.75, g1 * 0.4 + nappe * 0.6), haut));`);
  });

  const pbr = (o) => new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, ...o });   // deux faces : les plans simples du modèle se voient des deux côtés
  const texturee = (nom, o = {}) => pbr({ ...tex(nom), bumpScale: 1, roughness: 0.8, metalness: 0, ...o });
  const lin = (r, g, b) => new THREE.Color().setRGB(r, g, b);   // couleurs linéaires, comme dans Blender

  // Lumières : presque éteintes le jour, franches le soir.
  const lumineuse = (couleur, jour, soir) => {
    const m = pbr({ color: 0x1a1612, emissive: couleur, emissiveIntensity: jour, roughness: 0.6 });
    m.reglerLueur = (k) => { m.emissiveIntensity = jour + (soir - jour) * k; };
    return m;
  };

  // Feuillages : teinte par plante (couleur d'instance), vent, et soleil qui traverse la feuille.
  const feuillage = (c0, c1, hauteur, o = {}) => {
    const m = pbr({ color: 0xffffff, roughness: 0.62, metalness: 0, side: THREE.DoubleSide, envMapIntensity: 0.9, ...o });
    m.teintes = [lin(...c0), lin(...c1)];
    retoucher(m, `vent${hauteur}`, (s) => {
      s.uniforms.uTemps = temps;
      s.vertexShader = 'uniform float uTemps;\n' + s.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
        #ifdef USE_INSTANCING
          float phase = instanceMatrix[3].x * 0.37 + instanceMatrix[3].z * 0.53;
        #else
          float phase = 0.0;
        #endif
        float souple = smoothstep(${(hauteur * 0.15).toFixed(2)}, ${hauteur.toFixed(2)}, position.y) * ${(hauteur * 0.022).toFixed(3)};
        transformed.x += sin(uTemps * 1.1 + phase + position.y * 0.35) * souple + sin(uTemps * 2.9 + phase * 1.7 + position.x * 1.3) * souple * 0.3;
        transformed.z += cos(uTemps * 0.9 + phase * 1.3 + position.y * 0.3) * souple * 0.8;`);
    });
    retoucher(m, `coeur${hauteur}`, (s) => {
      s.vertexShader = 'varying vec3 vPlante;\n' + s.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vPlante = position;');
      s.fragmentShader = 'varying vec3 vPlante;\n' + s.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
        float bout = max(clamp(length(vPlante.xz) / ${(hauteur * 0.42).toFixed(2)}, 0.0, 1.0), pow(clamp(vPlante.y / ${hauteur.toFixed(2)}, 0.0, 1.0), 2.0));
        float fibre = sin(vPlante.x * 37.0 + vPlante.y * 23.0) * sin(vPlante.z * 31.0 - vPlante.y * 17.0);
        diffuseColor.rgb *= mix(0.5, 1.18, bout) * (1.0 + 0.1 * fibre);`);
    });
    retoucher(m, 'contrejour', (s) => {
      s.fragmentShader = s.fragmentShader.replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
        #if NUM_DIR_LIGHTS > 0
          reflectedLight.directDiffuse += material.diffuseColor * directionalLights[0].color * max(dot(-normal, directionalLights[0].direction), 0.0) * 0.32;
        #endif`);
    });
    return m;
  };

  // Vitrages : transparents de face, réfléchissants en vue rasante.
  const verre = retoucher(pbr({ color: lin(0.55, 0.72, 0.72), roughness: 0.03, metalness: 0, transparent: true, opacity: 1, depthWrite: false, envMapIntensity: 1.5 }), 'verre', (s) => {
    s.fragmentShader = s.fragmentShader.replace('#include <opaque_fragment>',
      'float rasant = pow(1.0 - saturate(abs(dot(normalize(vViewPosition), normal))), 3.0);\n diffuseColor.a = mix(0.16, 0.9, rasant);\n outgoingLight = mix(outgoingLight * 0.35, outgoingLight, rasant);\n#include <opaque_fragment>');
  });
  verre.sansOmbre = true;

  // Eau des piscines : reflet du ciel selon l'angle, fond turquoise où dansent les caustiques.
  const eau = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { ...cielUniformes, uTempsEau: temps, uLueur: lueur },
    // Les huit piscines sont les copies d'un seul maillage : sans instanceMatrix, toutes tombaient au même endroit,
    // hors des bassins, et le bassin montrait le gazon. Copie seule (villa coupée) : instanceMatrix n'existe pas.
    vertexShader: /* glsl */`varying vec3 vMonde; varying vec3 vNormale;
      void main() {
        mat4 place = modelMatrix;
        #ifdef USE_INSTANCING
          place = place * instanceMatrix;
        #endif
        vec4 m = place * vec4(position, 1.0); vMonde = m.xyz; vNormale = normalize(mat3(place) * normal);
        gl_Position = projectionMatrix * viewMatrix * m;
      }`,
    fragmentShader: /* glsl */`${CIEL_GLSL}
      uniform float uTempsEau; uniform float uLueur;
      varying vec3 vMonde; varying vec3 vNormale;
      float caustique(vec2 uv, float t) {
        vec2 p = mod(uv * 6.2831853, 6.2831853) - 250.0, i = p; float c = 1.0;
        for (int n = 0; n < 4; n++) {
          float tt = t * (1.0 - 3.5 / float(n + 1));
          i = p + vec2(cos(tt - i.x) + sin(tt + i.y), sin(tt - i.y) + cos(tt + i.x));
          c += 1.0 / length(vec2(p.x / (sin(i.x + tt) / 0.005), p.y / (cos(i.y + tt) / 0.005)));
        }
        c = 1.17 - pow(c / 4.0, 1.4);
        return pow(abs(c), 8.0);
      }
      void main() {
        if (vNormale.y < 0.5) discard;
        vec2 p = vMonde.xz; float t = uTempsEau;
        vec2 pente = vec2(0.0);
        pente += vec2(0.8, 0.6) * cos(dot(p, vec2(0.8, 0.6)) * 2.3 + t * 1.3) * 0.035;
        pente += vec2(-0.5, 0.86) * cos(dot(p, vec2(-0.5, 0.86)) * 4.1 + t * 1.9) * 0.025;
        pente += vec2(0.2, -0.98) * cos(dot(p, vec2(0.2, -0.98)) * 7.7 + t * 2.6) * 0.016;
        pente += (vec2(bruit(p * 5.0 + t * 0.6), bruit(p * 5.0 - t * 0.5 + 9.0)) - 0.5) * 0.05;
        vec3 n = normalize(vec3(-pente.x, 1.0, -pente.y));
        vec3 v = normalize(cameraPosition - vMonde);
        float f = 0.02 + 0.98 * pow(1.0 - max(dot(n, v), 0.0), 5.0);
        vec3 r = reflect(-v, n); r.y = abs(r.y);
        vec3 reflet = ciel(r);
        float jour = clamp(uSoleil.y * 3.0 + 0.25, 0.25, 1.0);
        float c = caustique(p * 0.42 + n.xz * 0.6, t * 0.55);
        vec3 fond = vec3(0.07, 0.62, 0.7) * (0.8 + 1.5 * c) * jour * mix(vec3(1.0), uCouleurSoleil, 0.5);
        fond += vec3(0.05, 0.5, 0.56) * uLueur * (0.9 + 0.8 * c);            // éclairage de bassin, le soir
        vec3 couleur = mix(fond, reflet, f);
        gl_FragColor = vec4(couleur, mix(0.72, 1.0, f));
      }`,
  });
  eau.sansOmbre = true;

  const interieur = { envMapIntensity: 0.4 };   // l'intérieur ne reçoit pas tout le ciel
  const M = {
    Enduit_Beige: () => varier(texturee('enduit', { roughness: 0.93, bumpScale: 0.6 }), 0.06, 0.11),
    // en façade : bandes et joints creux ; à plat (toits, couvertines) : une étanchéité claire, sans dessin
    Travertin_Strie: () => retoucher(texturee('travertin', { roughness: 0.7, bumpScale: 1.1 }), 'dessus', (s) => {
      s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
        float dessus = smoothstep(0.8, 0.95, abs(normalize((vec4(vNormal, 0.0) * viewMatrix).xyz).y));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.78, 0.76, 0.72), dessus);`);
    }),
    Bois_Composite: () => texturee('bois', { roughness: 0.6, bumpScale: 0.8 }),
    Bois_Deck: () => texturee('deck', { roughness: 0.7, bumpScale: 2 }),
    Bois_Pin_Jeux: () => texturee('bois', { roughness: 0.7, color: lin(1.25, 1.2, 1.05) }),
    Alu_Noir_RAL7016: () => pbr({ color: 0x383e42, roughness: 0.42, metalness: 0.75 }),
    Bronze_Portique: () => pbr({ color: lin(0.075, 0.055, 0.042), roughness: 0.42, metalness: 0.7 }),   // bronze foncé du rendu de l’entrée (v16.59)
    Dallage_Ext: () => varier(texturee('dalle', { roughness: 0.78, bumpScale: 1.2 }), 0.05, 0.09),
    Plage_Travertin: () => texturee('dalle', { roughness: 0.6, bumpScale: 1.2, color: lin(1.04, 1.03, 1.0) }),
    Pave_Trottoir: () => varier(texturee('pave', { roughness: 0.86, bumpScale: 1.6 }), 0.07, 0.07),
    Asphalte: () => varier(texturee('asphalte', { roughness: 0.92, bumpScale: 0.8 }), 0.1, 0.03),
    Gazon: () => varier(texturee('gazon', { roughness: 0.95, bumpScale: 1.5 }), 0.16, 0.035),
    Terre_Exterieure: () => paysage(texturee('terre', { roughness: 1, bumpScale: 1 })),
    Sol_Lointain: () => varier(texturee('terre', { roughness: 1 }), 0.1, 0.012),
    Sable_Jeux: () => texturee('terre', { roughness: 1, color: lin(1.15, 1.12, 1.0) }),
    Terreau: () => texturee('terreau', { roughness: 1, bumpScale: 2 }),
    Carrelage_Piscine: () => texturee('mosaique', { roughness: 0.3 }),
    Marbre_Clair: () => texturee('marbreClair', { roughness: 0.22, ...interieur }),
    Marbre_Noir: () => texturee('marbreNoir', { roughness: 0.14 }),
    Pierre_Moellons: () => texturee('pierre', { roughness: 0.92, bumpScale: 5 }),
    Ceramique_Blanche: () => pbr({ color: 0xf2f0ea, roughness: 0.16, metalness: 0 }),
    Marquage_Blanc: () => pbr({ color: 0xe8e6df, roughness: 0.7 }),
    Bordure: () => pbr({ color: 0xb9b5ac, roughness: 0.85 }),
    Osier: () => texturee('osier', { roughness: 0.85 }),
    Coussin_Pied_De_Poule: () => texturee('piedDePoule', { roughness: 0.95 }),
    Tronc_Dattier: () => texturee('tronc', { roughness: 0.95, bumpScale: 6 }),
    Tronc_Washingtonia: () => texturee('tronc', { roughness: 0.95, bumpScale: 4, color: lin(1.05, 1.02, 0.98) }),
    Tronc_Cycas: () => texturee('tronc', { roughness: 0.95, bumpScale: 4, color: lin(0.7, 0.62, 0.55) }),
    Ecorce: () => texturee('ecorce', { roughness: 0.95, bumpScale: 5 }),
    Verre: () => verre,
    Eau_Piscine: () => eau,
    LED: () => lumineuse(lin(1.0, 0.8, 0.52), 0.9, 7),
    Lampe: () => lumineuse(lin(1.0, 0.82, 0.6), 0.5, 5),
    Flamme_Brasero: () => lumineuse(lin(1.0, 0.42, 0.08), 2.5, 7),
    Plafond_Blanc: () => { const m = pbr({ color: 0xe9e4da, roughness: 0.95, ...interieur, emissive: lin(1.0, 0.8, 0.55), emissiveIntensity: 0 }); m.reglerLueur = (k) => { m.emissiveIntensity = 0.55 * k; }; return m; },
    Cloison_Blanche: () => { const m = pbr({ color: 0xece7de, roughness: 0.95, ...interieur, emissive: lin(1.0, 0.78, 0.52), emissiveIntensity: 0 }); m.reglerLueur = (k) => { m.emissiveIntensity = 0.28 * k; }; return m; },
    // feuillages : les deux teintes extrêmes viennent des matières Blender
    Palme_Verte: () => feuillage([0.07, 0.16, 0.035], [0.3, 0.42, 0.1], 9),
    Palme_Eventail: () => feuillage([0.1, 0.22, 0.05], [0.33, 0.45, 0.14], 12),
    Palme_Seche: () => feuillage([0.28, 0.2, 0.11], [0.5, 0.38, 0.22], 12, { roughness: 0.9 }),
    Feuillage_Arbre: () => feuillage([0.06, 0.15, 0.03], [0.28, 0.4, 0.09], 6),
    Feuillage_Olivier: () => feuillage([0.1, 0.17, 0.06], [0.3, 0.38, 0.18], 4),
    Feuillage_Buisson: () => feuillage([0.14, 0.24, 0.04], [0.42, 0.52, 0.12], 1.2),
    Feuille_Tropicale: () => feuillage([0.06, 0.2, 0.04], [0.25, 0.48, 0.1], 1.5),
    Graminee: () => feuillage([0.3, 0.36, 0.12], [0.62, 0.62, 0.3], 1.0),
    Agave: () => feuillage([0.2, 0.33, 0.3], [0.45, 0.55, 0.45], 30),
    // plantes en pot de la villa, mesurées depuis le sol : presque immobiles
    Feuillage: () => { const m = feuillage([0.12, 0.25, 0.06], [0.12, 0.25, 0.06], 40); m.color = lin(0.14, 0.3, 0.07); return m; },
  };
  const DEDANS = new Set(['Tissu_Blanc', 'Tissu_Beige', 'Tapis_Laine', 'Laque_Blanche', 'Ecran_TV', 'Pot_Terre_Cuite', 'Miroir', 'Coussin_Rose_Beige']);

  const faites = new Map();
  /** La matière du site pour une matière du fichier 3D (reconnue à son nom Blender). */
  const pour = (origine) => {
    const nom = origine.name.replace(/\.\d+$/, '');
    if (!faites.has(nom)) {
      let m = M[nom] ? M[nom]() : origine;
      if (!M[nom] && DEDANS.has(nom)) m.envMapIntensity = 0.45;
      m.name = nom;
      faites.set(nom, m);
    }
    return faites.get(nom);
  };
  const reglerLueur = (k) => { lueur.value = k; for (const m of faites.values()) if (m.reglerLueur) m.reglerLueur(k); };
  return { pour, temps, lueur, reglerLueur };
}
