'use strict';

/*
 * Copie Three.js et les modules utiles de node_modules vers frontend/vendor/three (le site se sert sans outil de construction).
 * Les modules « addons » importent 'three' : ce nom est remplacé par le chemin du fichier copié, pour se passer d'importmap.
 *   npm run three
 */
const fs = require('node:fs');
const path = require('node:path');

const SOURCE = path.join(__dirname, '..', 'node_modules', 'three');
const CIBLE = path.join(__dirname, '..', 'frontend', 'vendor', 'three');
const ENTREES = [
  'controls/OrbitControls.js', 'loaders/GLTFLoader.js', 'loaders/DRACOLoader.js',
  'postprocessing/EffectComposer.js', 'postprocessing/RenderPass.js', 'postprocessing/GTAOPass.js',
  'postprocessing/UnrealBloomPass.js', 'postprocessing/OutputPass.js',
];

fs.rmSync(CIBLE, { recursive: true, force: true });
fs.mkdirSync(path.join(CIBLE, 'draco'), { recursive: true });
for (const f of ['three.module.min.js', 'three.core.min.js']) fs.copyFileSync(path.join(SOURCE, 'build', f), path.join(CIBLE, f));
for (const f of ['draco_decoder.wasm', 'draco_wasm_wrapper.js', 'draco_decoder.js']) fs.copyFileSync(path.join(SOURCE, 'examples/jsm/libs/draco/gltf', f), path.join(CIBLE, 'draco', f));
fs.copyFileSync(path.join(SOURCE, 'LICENSE'), path.join(CIBLE, 'LICENSE'));

const faits = new Set();
const copier = (rel) => {
  if (faits.has(rel)) return;
  faits.add(rel);
  const vers = path.join(CIBLE, 'addons', rel);
  const racine = path.relative(path.dirname(vers), path.join(CIBLE, 'three.module.min.js')).split(path.sep).join('/');
  let code = fs.readFileSync(path.join(SOURCE, 'examples/jsm', rel), 'utf8');
  for (const [, dep] of code.matchAll(/from\s+'(\.{1,2}\/[^']+)'/g)) copier(path.posix.join(path.posix.dirname(rel), dep));
  code = code.replace(/from\s+'three'/g, `from '${racine}'`);
  fs.mkdirSync(path.dirname(vers), { recursive: true });
  fs.writeFileSync(vers, code);
};
ENTREES.forEach(copier);
const version = JSON.parse(fs.readFileSync(path.join(SOURCE, 'package.json'), 'utf8')).version;
console.log(`three ${version} : ${faits.size} modules copiés dans frontend/vendor/three`);
