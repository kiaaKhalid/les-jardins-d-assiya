/* Les Jardins d’Assiya — admin : avancement des travaux (description et photos par poste), planning et prestataires, réserves et PV,
   client et paiements, historique des modifications, villa par villa. */
(function () {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const deux = (n) => String(n).padStart(2, '0');
  const nf = (n) => n.toLocaleString('fr-FR');
  const dh = (n) => `${nf(n)} DH`;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const lireJson = (url) => fetch(url, { cache: 'no-store' }).then((r) => { if (!r.ok) throw new Error(`${url} : ${r.status}`); return r.json(); });
  const sessionPerdue = () => {
    $('#connexion').hidden = false;
    let nom = ''; try { nom = localStorage.getItem('lm-nom') || ''; } catch { /* stockage indisponible */ }
    if (!$('#nomAuteur').value) $('#nomAuteur').value = nom;
    (nom ? $('#mdp') : $('#nomAuteur')).focus();
  };
  // corps JSON, ou une photo envoyée telle quelle avec son type
  const envoyer = (url, methode, corps, type = 'application/json') => fetch(url, { method: methode, headers: { 'Content-Type': type }, body: type === 'application/json' ? JSON.stringify(corps || {}) : corps })
    .then(async (r) => {
      const d = await r.json().catch(() => ({}));
      if (r.status === 401 && !url.endsWith('/connexion')) {
        sessionPerdue();
        throw Object.assign(new Error('Session expirée : reconnectez-vous, ce qui est à l\'écran reste affiché'), { statut: 401 });
      }
      if (r.status === 413) throw Object.assign(new Error('Fichier trop lourd : 4 Mo au plus'), { statut: 413 });
      if (!r.ok) throw Object.assign(new Error(d.erreur || `Erreur ${r.status}`), { statut: r.status });
      if (!/\/(connexion|deconnexion)$/.test(url)) chargerJournal(); // toute écriture réussie s'inscrit dans l'historique
      return d;
    });
  const icone = (d) => `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const ICONE_EFFACER = icone('<path d="M18 6 6 18M6 6l12 12"/>');
  const ICONE_IMAGE = icone('<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>');
  const ICONE_PLUS = icone('<path d="M5 12h14M12 5v14"/>');
  const MAX_PHOTOS = 8; // comme le serveur

  let postes = [], villasData = [], valeurs = {}, maj = {}, ventes = {}, notes = {};
  let suivi = {}, parts = [50, 40, 10], reserves = {}, documents = {}, journal = [];
  let villa = null, brouillon = {}, brouillonSuivi = {}, onglet = 'travaux', fenetrePoste = null, sortie = false, reglages = null; // reglages : brouillon de la liste des postes

  // ------------------------------------------------------------------ travaux
  // pourcentage d'un poste (les postes comptés deviennent une part)
  const brut = (p, v) => (v == null ? null : p.quantite ? v / p.quantite * 100 : v);
  const pct = (p, v) => (v == null ? null : Math.round(brut(p, v)));
  // avancement de la villa : moyenne de TOUS les postes, un poste vide compte 0 (à faire) ; null si rien n'est saisi
  const global = (vals) => {
    const k = postes.map((p) => brut(p, vals[p.id])), renseignes = k.filter((x) => x != null).length;
    return { total: renseignes ? Math.round(k.reduce((a, b) => a + (b || 0), 0) / postes.length) : null, renseignes };
  };
  const valsDe = (lot) => (lot === villa ? brouillon : valeurs[lot] || {}); // la villa ouverte suit son brouillon
  const etat = (k) => (k == null ? ['nr', 'Non renseigné'] : k >= 100 ? ['fini', 'Terminé'] : k > 0 ? ['cours', 'En cours'] : ['avenir', 'À venir']);
  // segments remplis de 0 à 1 (null = non renseigné) ; largeurs posées en JS, la CSP de l'admin refuse les attributs style
  const segments = (el, parts) => {
    el.style.gridTemplateColumns = `repeat(${parts.length}, 1fr)`;
    el.replaceChildren(...parts.map((k) => {
      const seg = document.createElement('span'), i = document.createElement('i');
      seg.className = k == null ? 'seg nr' : 'seg'; i.style.width = `${(k || 0) * 100}%`; seg.append(i);
      return seg;
    }));
  };
  const ruban = (el, vals) => segments(el, postes.map((p) => { const k = pct(p, vals[p.id]); return k == null ? null : k / 100; }));
  const dateHeure = (iso) => new Date(iso).toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' });
  const changements = () => postes.filter((p) => (brouillon[p.id] ?? null) !== ((valeurs[villa] || {})[p.id] ?? null)).length;
  const noteDe = (lot, poste) => (notes[lot] || {})[poste] || { description: '', photos: [] };

  // ------------------------------------------------------------------ ventes
  const venteDe = (lot) => ventes[lot] || { prenom: '', nom: '', prix: null, mois: 12, debut: null, paiements: [] };
  const prochainDe = (lot) => venteDe(lot).prochain || { date: null, montant: null };
  const prochainEnRetard = (lot) => {
    const x = prochainDe(lot), v = venteDe(lot);
    if (!x.date || x.date >= aujourdhui()) return false;
    return !((v.prix && paye(v) >= v.prix) || v.paiements.some((q) => q.date >= x.date)); // déjà réglé : plus d'alerte
  };
  const paye = (v) => v.paiements.reduce((a, p) => a + p.montant, 0);
  const partPayee = (v) => Math.floor(paye(v) / v.prix * 100); // arrondi par défaut : 100 % seulement une fois tout payé
  const nomClient = (v) => `${v.prenom} ${v.nom}`.trim();
  const jour = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
  const aujourdhui = () => { const d = new Date(); return `${d.getFullYear()}-${deux(d.getMonth() + 1)}-${deux(d.getDate())}`; };
  // montant tapé avec ou sans espaces : nombre, null si vide, NaN s'il ne se lit pas
  const lireDh = (s) => { const t = s.replace(/[\s.]/g, ''); return t === '' ? null : /^\d+$/.test(t) ? Number(t) : NaN; };

  // ------------------------------------------------------------------ démarrage et connexion
  async function demarrer() {
    const [a, p, s] = await Promise.all([lireJson('/api/avancement').catch(() => lireJson('/data/avancement.json')), lireJson('/data/projet.json'), lireJson('/api/admin/session')]);
    postes = a.postes;
    villasData = p.villas.slice().sort((x, y) => x.lot - y.lot);
    if (s.connecte) { connecte(s.nom, s.role || null, s.sections || []); return ouvrir(); }
    sessionPerdue();
    if (!s.actif) $('#connexion .message').textContent = "Admin fermé : le mot de passe (JA_ADMIN_PASSWORD) n'est pas défini sur le serveur.";
  }
  let moi = '', monRole = null, mesSections = [];
  const permis = (s) => monRole === 'acces' || mesSections.includes(s);
  const connecte = (nom, role, sections) => { moi = nom || ''; if (role !== undefined) monRole = role; if (sections) mesSections = sections; $('#connecte').textContent = nom ? `Connecté : ${nom}` : ''; };

  // l'œil : afficher ou masquer le mot de passe tapé
  $('#voirMdp').addEventListener('click', () => {
    const champ = $('#mdp'), voir = champ.type === 'password';
    champ.type = voir ? 'text' : 'password';
    $('#voirMdp').setAttribute('aria-pressed', String(voir));
    $('#voirMdp').setAttribute('aria-label', voir ? 'Masquer le mot de passe' : 'Afficher le mot de passe');
    champ.focus();
  });
  $('.connexion-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const identifiant = $('#nomAuteur').value.trim();
      if (identifiant.length < 2) { $('#connexion .message').textContent = "Nom d'utilisateur : 2 à 40 caractères."; $('#nomAuteur').focus(); return; }
      const r = await envoyer('/api/admin/connexion', 'POST', { motDePasse: $('#mdp').value, identifiant });
      try { localStorage.setItem('lm-nom', r.nom || identifiant); } catch { /* stockage refusé : on retapera le nom */ }
      const avant = [moi, monRole, mesSections.join()].join('|');
      connecte(r.nom || identifiant, r.role || null, r.sections || []);
      $('#mdp').value = ''; $('#mdp').type = 'password'; $('#voirMdp').setAttribute('aria-pressed', 'false'); $('#voirMdp').setAttribute('aria-label', 'Afficher le mot de passe');
      $('#connexion').hidden = true;
      // autre compte ou autres sections : la page repart de zéro (rien de l'ancien compte ne reste à l'écran)
      if (!$('#travaux').hidden && avant !== [moi, monRole, mesSections.join()].join('|')) { location.reload(); return; }
      if (!$('#travaux').hidden) { // session expirée en cours de saisie, même compte
        if (!$('#reglages').hidden) chargerComptes();
        message('Reconnecté : vous pouvez enregistrer'); return;
      }
      await ouvrir();
    } catch (err) {
      $('#connexion .message').textContent = err.message;
    }
  });
  $('#deconnexion').addEventListener('click', async () => {
    if ((aEnregistrer() || descriptionModifiee() || reglagesModifies()) && !confirm('Des changements ne sont pas enregistrés. Se déconnecter quand même ?')) return;
    sortie = true;
    await envoyer('/api/admin/deconnexion', 'POST').catch(() => {});
    location.reload();
  });

  async function ouvrir() {
    const si = (ok, url, vide) => (ok ? lireJson(url) : Promise.resolve(vide)); // section non permise : rien à lire
    const [a, v, n, s, r, d] = await Promise.all([lireJson('/api/avancement'), si(permis('vente'), '/api/admin/ventes', { ventes: {} }),
      si(permis('travaux'), '/api/admin/notes', { notes: {} }), si(permis('planning') || permis('prestataires'), '/api/admin/suivi', { suivi: {} }),
      si(permis('reserves'), '/api/admin/reserves', { reserves: {} }), si(permis('reserves'), '/api/admin/documents', { documents: {} })]);
    ({ lots: valeurs, maj } = a);
    if (a.postes) postes = a.postes;
    ventes = v.ventes; notes = n.notes;
    suivi = s.suivi; parts = s.parts || parts; reserves = r.reserves; documents = d.documents;
    $('#travaux').hidden = false;
    $('#datePaiement').value = aujourdhui();
    choisir(villasData[0].lot);
    appliquerSections();
  }
  // onglets des sections permises seulement ; le premier permis s'ouvre ; la liste des postes de même
  function appliquerSections() {
    for (const b of ONGLETS) b.hidden = !permis(b.dataset.onglet);
    const premier = ONGLETS.find((b) => !b.hidden);
    $('#postesReglages').hidden = !permis('postes');
    $('#metaReglages').textContent = permis('postes') ? "Postes du tableau d'avancement, comptes et accès" : 'Votre compte et votre mot de passe';
    $('.onglets').hidden = !premier;
    $('#aucunAcces').hidden = !!premier;
    if (!premier) { for (const b of ONGLETS) $(`#${b.getAttribute('aria-controls')}`).hidden = true; return; }
    if (!permis(onglet)) changerOnglet(premier.dataset.onglet);
  }

  // ------------------------------------------------------------------ liste des villas et domaine (selon le volet ouvert)
  function cote() {
    const enRetard = villasData.filter((v) => retards(v.lot).postes.length).length;
    $('#retardDomaine').hidden = !enRetard;
    $('#retardDomaine').textContent = `${enRetard} villa${enRetard > 1 ? 's' : ''} en retard`;
    if (onglet !== 'vente') { // domaine : toutes les villas, une villa sans saisie compte 0
      const g = villasData.map((v) => global(valsDe(v.lot))), faites = g.filter((x) => x.total != null).length;
      $('#libelleDomaine').textContent = 'Domaine';
      $('#totalDomaine').textContent = faites ? `${Math.round(g.reduce((a, x) => a + (x.total || 0), 0) / g.length)} %` : '—';
      $('#detailDomaine').textContent = `${faites} villa${faites > 1 ? 's' : ''} renseignée${faites > 1 ? 's' : ''} sur ${villasData.length}`;
    } else {
      const t = villasData.map((v) => venteDe(v.lot)).filter((v) => v.prix).reduce((a, v) => ({ prix: a.prix + v.prix, paye: a.paye + paye(v) }), { prix: 0, paye: 0 });
      $('#libelleDomaine').textContent = 'Domaine · encaissé';
      $('#totalDomaine').textContent = t.prix ? `${Math.floor(t.paye / t.prix * 100)} %` : '—';
      $('#detailDomaine').textContent = t.prix ? `${dh(t.paye)} sur ${dh(t.prix)} · reste ${dh(Math.max(0, t.prix - t.paye))}` : 'Aucun prix de vente renseigné';
    }
    $('#villas').innerHTML = villasData.map((v) => {
      const x = venteDe(v.lot), c = nomClient(x);
      let chiffre;
      if (onglet !== 'vente') { const t = global(valsDe(v.lot)).total; chiffre = t == null ? 'Non renseigné' : `${t} %`; }
      else chiffre = x.prix ? `Payé ${dh(paye(x))} · ${partPayee(x)} %` : 'Sans prix';
      const r = retards(v.lot).postes.length;
      return `<button type="button" data-lot="${v.lot}" aria-current="${!reglages && v.lot === villa}"><b>Villa ${deux(v.lot)}</b><span>${chiffre}</span>${r ? `<i class="pastille">${r} en retard</i>` : ''}` +
        (c || x.prix ? `<span class="client"><em>${c ? esc(c) : 'Sans client'}</em>${x.prix ? `<small>${dh(x.prix)}</small>` : ''}</span>` : '') +
        '<span class="mini" aria-hidden="true"></span></button>';
    }).join('');
    for (const b of $('#villas').children) {
      const l = Number(b.dataset.lot), m = b.querySelector('.mini');
      if (onglet !== 'vente') ruban(m, valsDe(l));
      else { const x = venteDe(l); segments(m, [x.prix ? Math.min(1, paye(x) / x.prix) : null]); }
    }
  }

  // titre, client, chiffre clé du volet ouvert
  function entete() {
    const v = venteDe(villa), s = villasData.find((x) => x.lot === villa);
    $('#titreVilla').textContent = `Villa ${deux(villa)}`;
    $('#metaVilla').textContent = [nomClient(v), v.prix ? `prix ${dh(v.prix)}` : null, `Lot ${deux(villa)}${s.surface ? ` · parcelle de ${nf(s.surface)} m²` : ''}`, // surface absente du book : rien d'affiché
      onglet !== 'vente' ? (maj[villa] ? `mise à jour le ${dateHeure(maj[villa])}` : 'aucune saisie') : null].filter(Boolean).join(' · ');
    if (onglet !== 'vente') {
      const g = global(brouillon);
      $('#totalVilla').textContent = g.total == null ? '—' : `${g.total} %`;
      $('#detailVilla').textContent = g.renseignes ? `${g.renseignes} poste${g.renseignes > 1 ? 's' : ''} renseigné${g.renseignes > 1 ? 's' : ''} sur ${postes.length} · les postes vides comptent comme à faire` : `Non renseigné · ${postes.length} postes`;
    } else {
      $('#totalVilla').textContent = v.prix ? `${partPayee(v)} %` : '—';
      $('#detailVilla').textContent = v.prix ? 'du prix de vente payé' : 'Prix de vente non renseigné';
    }
    alertes();
  }

  // ------------------------------------------------------------------ villa choisie
  const aEnregistrer = () => villa !== null && (changements() > 0 || venteModifiee() || suiviModifies().length > 0);

  function choisir(lot) {
    if (aEnregistrer() && !confirm('Des changements ne sont pas enregistrés. Les abandonner ?')) return;
    if (reglages && !fermerReglages()) return;
    villa = lot;
    brouillon = Object.assign({}, valeurs[lot] || {});
    brouillonSuivi = suiviSauve(lot);
    journal = null; rendreJournal(); chargerJournal();
    $('#postes').innerHTML = postes.map((p, i) => {
      const max = p.quantite || 100, nom = `p-${p.id}`;
      return `<li class="poste" data-poste="${p.id}"><span class="n">${deux(i + 1)}</span><label for="${nom}">${esc(p.nom)}</label>` +
        `<input type="range" min="0" max="${max}" step="1" aria-label="${esc(p.nom)}, curseur">` +
        `<span class="valeur"><input id="${nom}" type="number" inputmode="numeric" min="0" max="${max}" step="1" placeholder="—">` +
        `<span>${p.quantite ? `/ ${p.quantite}` : '%'}</span></span>` +
        `<button type="button" class="effacer" aria-label="Effacer ${esc(p.nom)} (non renseigné)">${ICONE_EFFACER}</button>` +
        `<span class="etat"></span>` +
        `<button type="button" class="notes" aria-label="Description et photos : ${esc(p.nom)}">${ICONE_IMAGE}<span></span></button></li>`;
    }).join('');
    for (const p of postes) { ligne(p); ligneNotes(p); }
    remplirVente();
    rendreVente();
    $('#posteReserve').innerHTML = '<option value="">Toute la villa</option>' + postes.map((p) => `<option value="${esc(p.id)}">${esc(p.nom)}</option>`).join('');
    rendreSuivi(); rendreReserves(); rendreDocuments();
    rafraichir();
  }

  // met une ligne à jour d'après le brouillon
  function ligne(p) {
    const li = $(`[data-poste="${p.id}"]`), v = brouillon[p.id] ?? null, k = pct(p, v), [cls, txt] = etat(k);
    const r = li.querySelector('input[type=range]'), n = li.querySelector('input[type=number]');
    r.value = v ?? 0; r.style.setProperty('--p', `${k || 0}%`);
    if (document.activeElement !== n) n.value = v ?? '';
    li.classList.toggle('nr', v == null);
    li.classList.toggle('modifie', v !== ((valeurs[villa] || {})[p.id] ?? null));
    li.querySelector('.effacer').setAttribute('aria-hidden', String(v == null));
    li.querySelector('.effacer').tabIndex = v == null ? -1 : 0;
    const e = li.querySelector('.etat'); e.className = `etat ${cls}`; e.textContent = txt;
  }

  // bouton image du poste : doré et compté quand le poste a une description ou des photos
  function ligneNotes(p) {
    const n = noteDe(villa, p.id), b = $(`[data-poste="${p.id}"] .notes`), k = n.photos.length;
    b.classList.toggle('a-contenu', Boolean(n.description || k));
    b.querySelector('span').textContent = k || '';
    b.title = n.description || k ? [k ? `${k} photo${k > 1 ? 's' : ''}` : '', n.description ? 'description' : ''].filter(Boolean).join(' · ') : 'Ajouter une description ou des photos';
  }

  // ruban, en-tête, liste et barre d'enregistrement
  function rafraichir() {
    const g = global(brouillon);
    ruban($('#ruban'), brouillon);
    $('#ruban').setAttribute('aria-label', `Avancement de la villa : ${g.total == null ? 'non renseigné' : `${g.total} %`}`);
    entete();
    cote();
    const c = changements();
    $('#enregistrer').disabled = $('#annuler').disabled = !c;
    if (c) message(`${c} changement${c > 1 ? 's' : ''} non enregistré${c > 1 ? 's' : ''}`, true);
    else message(maj[villa] ? `Tout est enregistré · ${dateHeure(maj[villa])}` : 'Aucune saisie pour cette villa');
  }
  function message(t, aEnr = false) {
    const m = $('#etat'); m.textContent = t; m.classList.toggle('a-enregistrer', aEnr);
  }

  const posteDe = (el) => postes.find((p) => p.id === el.closest('[data-poste]').dataset.poste);
  $('#postes').addEventListener('input', (e) => {
    const p = posteDe(e.target), max = p.quantite || 100;
    if (e.target.type === 'range') brouillon[p.id] = Number(e.target.value);
    else {
      const s = e.target.value.trim();
      if (s === '') brouillon[p.id] = null;
      else if (/^\d+$/.test(s) && Number(s) <= max) brouillon[p.id] = Number(s);
      else return; // saisie incomplète ou hors bornes : on attend la suite
    }
    ligne(p); rafraichir();
  });
  $('#postes').addEventListener('change', (e) => { if (e.target.type === 'number') ligne(posteDe(e.target)); }); // remet le chiffre valide
  $('#postes').addEventListener('click', (e) => {
    const b = e.target.closest('.effacer, .notes');
    if (!b) return;
    const p = posteDe(b);
    if (b.classList.contains('notes')) return ouvrirNotes(p);
    brouillon[p.id] = null; ligne(p); rafraichir();
  });
  $('#villas').addEventListener('click', (e) => { const b = e.target.closest('[data-lot]'); if (b) choisir(Number(b.dataset.lot)); });
  $('#annuler').addEventListener('click', () => { brouillon = Object.assign({}, valeurs[villa] || {}); for (const p of postes) ligne(p); rafraichir(); });

  $('#saisie').addEventListener('submit', async (e) => {
    e.preventDefault();
    const corps = {};
    for (const p of postes) corps[p.id] = brouillon[p.id] ?? null;
    $('#enregistrer').disabled = true;
    try {
      const r = await envoyer(`/api/admin/avancement/${villa}`, 'PUT', { valeurs: corps });
      valeurs[villa] = r.valeurs; maj[villa] = r.maj; brouillon = Object.assign({}, r.valeurs);
      for (const p of postes) ligne(p);
      rafraichir();
      message(`Villa ${deux(villa)} enregistrée`);
    } catch (err) {
      message(err.message, true);
      $('#enregistrer').disabled = false;
    }
  });

  // ------------------------------------------------------------------ volets
  const ONGLETS = [...document.querySelectorAll('.onglets [role=tab]')];
  function changerOnglet(o) {
    onglet = o;
    for (const b of ONGLETS) {
      const actif = b.dataset.onglet === o;
      b.setAttribute('aria-selected', String(actif)); b.tabIndex = actif ? 0 : -1;
      $(`#${b.getAttribute('aria-controls')}`).hidden = !actif;
    }
    if (o === 'planning') rendrePlanning(); // avancement et état suivent la saisie des travaux
    if (o === 'prestataires') rendrePrestataires(); // l'entreprise vient du planning
    entete(); cote();
  }
  $('.onglets').addEventListener('click', (e) => { const b = e.target.closest('[role=tab]'); if (b) changerOnglet(b.dataset.onglet); });
  $('.onglets').addEventListener('keydown', (e) => {
    const vus = ONGLETS.filter((b) => !b.hidden), i = vus.findIndex((b) => b.dataset.onglet === onglet), n = vus.length;
    const j = { ArrowLeft: (i + n - 1) % n, ArrowRight: (i + 1) % n, Home: 0, End: n - 1 }[e.key];
    if (j === undefined || !n) return;
    e.preventDefault();
    changerOnglet(vus[j].dataset.onglet); vus[j].focus();
  });

  // ------------------------------------------------------------------ client et prix
  const formVente = () => ({ prenom: $('#prenom').value.trim(), nom: $('#nom').value.trim(), prix: lireDh($('#prixVente').value),
    prochainDate: $('#prochainDate').value || null, prochainMontant: lireDh($('#prochainMontant').value) });
  const venteModifiee = () => {
    if (villa === null) return false;
    const f = formVente(), v = venteDe(villa), x = prochainDe(villa);
    return ['prenom', 'nom', 'prix'].some((k) => f[k] !== v[k]) || f.prochainDate !== x.date || !Object.is(f.prochainMontant, x.montant);
  };
  function remplirVente() {
    const v = venteDe(villa), x = prochainDe(villa);
    $('#prenom').value = v.prenom; $('#nom').value = v.nom;
    $('#prixVente').value = v.prix ? nf(v.prix) : '';
    $('#prochainDate').value = x.date || ''; $('#prochainMontant').value = x.montant ? nf(x.montant) : '';
    $('#enregistrerVente').disabled = true;
    messageVente('');
  }
  const messageVente = (t, erreur = false) => { $('#etatVente').textContent = t; $('#etatVente').classList.toggle('erreur', erreur); };
  const messagePaiement = (t, erreur = false) => { $('#etatPaiement').textContent = t; $('#etatPaiement').classList.toggle('erreur', erreur); };

  // relevé : prix, payé, pourcentage sur une barre ; liste des paiements
  function rendreVente() {
    const v = venteDe(villa), p = paye(v), k = v.prix ? Math.min(100, p / v.prix * 100) : 0;
    $('#sommePayee').textContent = v.prix ? dh(p) : '—';
    $('#sommePrix').textContent = v.prix ? dh(v.prix) : 'Non renseigné';
    $('#sommeReste').textContent = v.prix ? dh(Math.max(0, v.prix - p)) : '—';
    $('#barrePaiement i').style.width = `${k}%`;
    $('#barrePaiement').setAttribute('aria-valuenow', String(Math.floor(k)));
    $('#barrePaiement').setAttribute('aria-label', v.prix ? `${dh(p)} payés sur ${dh(v.prix)}` : 'Prix de vente non renseigné');
    $('#pctPaiement').textContent = v.prix ? `${partPayee(v)} %` : '—';
    const n = v.paiements.length;
    $('#detailVente').textContent = !v.prix ? 'Renseignez le prix de vente pour suivre les paiements'
      : p >= v.prix ? `Villa payée en totalité · ${n} paiement${n > 1 ? 's' : ''}`
      : n ? `${n} paiement${n > 1 ? 's' : ''} reçu${n > 1 ? 's' : ''}` : 'Aucun paiement reçu';
    $('#paiements').innerHTML = n
      ? v.paiements.slice().reverse().map((x) => `<li data-id="${x.id}"><span class="date">${jour(x.date)}</span><span class="note">${esc(x.note)}</span>` +
        `<span class="montant">${dh(x.montant)}</span><button type="button" class="effacer" aria-label="Supprimer le paiement du ${jour(x.date)}">${ICONE_EFFACER}</button></li>`).join('')
      : '<li class="vide">Aucun paiement enregistré</li>';
    const x = prochainDe(villa), tard = prochainEnRetard(villa);
    $('#prochainVente').textContent = x.date || x.montant ? `Prochain paiement : ${x.date ? jour(x.date) : 'date non renseignée'}${x.montant ? ` · ${dh(x.montant)}` : ''}${tard ? ' · en retard' : ''}` : 'Prochain paiement : non renseigné';
    $('#prochainVente').classList.toggle('retard', tard);
    for (const el of $('#formPaiement').elements) el.disabled = !v.prix || p >= v.prix;
    messagePaiement(!v.prix ? "Fixez d'abord le prix de vente" : p >= v.prix ? 'La villa est payée en totalité' : '');
  }
  const apresVente = (r, texte) => { ventes[r.lot] = r.vente; if (r.lot !== villa) return; rendreVente(); entete(); cote(); messagePaiement(texte); };

  $('#formVente').addEventListener('input', () => { $('#enregistrerVente').disabled = !venteModifiee(); messageVente(''); });
  $('#prochainMontant').addEventListener('change', (e) => { const n = lireDh(e.target.value); if (Number.isInteger(n)) e.target.value = nf(n); });
  $('#prixVente').addEventListener('change', (e) => { const n = lireDh(e.target.value); if (Number.isInteger(n)) e.target.value = nf(n); });
  $('#formVente').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = formVente();
    if (Number.isNaN(f.prix) || f.prix === 0) return messageVente('Prix de vente : chiffres seulement, en dirhams', true);
    if (Number.isNaN(f.prochainMontant) || f.prochainMontant === 0 || f.prochainMontant > 1e10) return messageVente('Montant du prochain paiement : chiffres seulement, en dirhams', true);
    $('#enregistrerVente').disabled = true;
    try {
      const r = await envoyer(`/api/admin/ventes/${villa}`, 'PUT', f);
      ventes[r.lot] = r.vente;
      if (r.lot !== villa) return;
      remplirVente(); rendreVente(); entete(); cote();
      messageVente('Enregistré');
    } catch (err) {
      messageVente(err.message, true);
      $('#enregistrerVente').disabled = false;
    }
  });

  $('#montantPaiement').addEventListener('change', (e) => { const n = lireDh(e.target.value); if (Number.isInteger(n)) e.target.value = nf(n); });
  $('#formPaiement').addEventListener('submit', async (e) => {
    e.preventDefault();
    const montant = lireDh($('#montantPaiement').value);
    if (!montant) return messagePaiement('Montant : chiffres seulement, en dirhams', true);
    if (!$('#datePaiement').value) return messagePaiement('Date du paiement manquante', true);
    try {
      const r = await envoyer(`/api/admin/ventes/${villa}/paiements`, 'POST', { montant, date: $('#datePaiement').value, note: $('#notePaiement').value.trim() });
      $('#montantPaiement').value = ''; $('#notePaiement').value = '';
      apresVente(r, `Paiement de ${dh(montant)} ajouté`);
    } catch (err) {
      messagePaiement(err.message, true);
    }
  });
  $('#paiements').addEventListener('click', async (e) => {
    const b = e.target.closest('.effacer');
    if (!b) return;
    const id = Number(b.closest('[data-id]').dataset.id), x = venteDe(villa).paiements.find((q) => q.id === id);
    if (!confirm(`Supprimer le paiement de ${dh(x.montant)} du ${jour(x.date)} ?`)) return;
    try {
      apresVente(await envoyer(`/api/admin/paiements/${id}`, 'DELETE'), 'Paiement supprimé');
    } catch (err) {
      messagePaiement(err.message, true);
    }
  });

  // ------------------------------------------------------------------ fenêtre d'un poste : description et photos
  const descriptionModifiee = () => fenetrePoste !== null && $('#description').value.trim() !== noteDe(villa, fenetrePoste.id).description;
  const messageNote = (t, erreur = false) => { $('#etatNote').textContent = t; $('#etatNote').classList.toggle('erreur', erreur); };

  function ouvrirNotes(p) {
    fenetrePoste = p;
    $('#fenetreMeta').textContent = `Villa ${deux(villa)} · poste ${deux(postes.indexOf(p) + 1)}`;
    $('#fenetreTitre').textContent = p.nom;
    $('#description').value = noteDe(villa, p.id).description;
    messageNote('');
    photos();
    $('#fenetre').showModal();
  }
  function photos() {
    const n = noteDe(villa, fenetrePoste.id);
    $('#comptePhotos').textContent = `${n.photos.length} sur ${MAX_PHOTOS}`;
    $('#photos').innerHTML = n.photos.map((id, i) => `<figure data-id="${id}"><a href="/api/photos/${id}" target="_blank" rel="noopener">` +
      `<img src="/api/photos/${id}" alt="Photo ${i + 1} : ${esc(fenetrePoste.nom)}" loading="lazy"></a>` +
      `<button type="button" class="retirer" aria-label="Supprimer la photo ${i + 1}">${ICONE_EFFACER}</button></figure>`).join('') +
      (n.photos.length < MAX_PHOTOS ? `<button type="button" class="ajouter-photo">${ICONE_PLUS}<span>Ajouter des photos</span></button>` : '');
    $('#enregistrerNote').disabled = !descriptionModifiee();
  }
  function noter(lot, poste, note) {
    (notes[lot] = notes[lot] || {})[poste] = note;
    if (lot !== villa) return;
    ligneNotes(postes.find((p) => p.id === poste));
    if (fenetrePoste && fenetrePoste.id === poste) photos();
  }
  function fermerNotes() {
    if (descriptionModifiee() && !confirm("La description n'est pas enregistrée. Fermer quand même ?")) return;
    $('#fenetre').close();
  }
  $('#fenetre').addEventListener('cancel', (e) => { e.preventDefault(); fermerNotes(); }); // touche Échap
  $('#fenetre').addEventListener('close', () => { fenetrePoste = null; });
  $('#fenetre').addEventListener('click', (e) => { if (e.target === $('#fenetre')) fermerNotes(); }); // clic sur le fond
  $('#fermerFenetre').addEventListener('click', fermerNotes);
  $('#fermerNote').addEventListener('click', fermerNotes);
  $('#description').addEventListener('input', () => { $('#enregistrerNote').disabled = !descriptionModifiee(); messageNote(''); });
  $('#enregistrerNote').addEventListener('click', async () => {
    const lot = villa, p = fenetrePoste;
    $('#enregistrerNote').disabled = true;
    try {
      const r = await envoyer(`/api/admin/notes/${lot}/${p.id}`, 'PUT', { description: $('#description').value });
      noter(r.lot, r.poste, r.note);
      messageNote('Description enregistrée');
    } catch (err) {
      messageNote(err.message, true);
      $('#enregistrerNote').disabled = false;
    }
  });

  // photo réduite à 1 600 px au plus, en JPEG : légère pour la base, nette à l'écran
  async function reduire(fichier) {
    const img = await createImageBitmap(fichier, { imageOrientation: 'from-image' });
    const k = Math.min(1, 1600 / Math.max(img.width, img.height)), c = document.createElement('canvas');
    c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    img.close();
    return new Promise((ok, ko) => c.toBlob((b) => (b ? ok(b) : ko(new Error('Photo illisible'))), 'image/jpeg', 0.82));
  }
  $('#photos').addEventListener('click', async (e) => {
    if (e.target.closest('.ajouter-photo')) return $('#fichiers').click();
    const b = e.target.closest('.retirer');
    if (!b || !confirm('Supprimer cette photo ?')) return;
    try {
      const r = await envoyer(`/api/admin/photos/${b.closest('[data-id]').dataset.id}`, 'DELETE');
      noter(r.lot, r.poste, r.note);
      messageNote('Photo supprimée');
    } catch (err) {
      messageNote(err.message, true);
    }
  });
  $('#fichiers').addEventListener('change', async (e) => {
    const fichiers = [...e.target.files], lot = villa, p = fenetrePoste;
    e.target.value = '';
    for (const [i, f] of fichiers.entries()) {
      if (noteDe(lot, p.id).photos.length >= MAX_PHOTOS) return messageNote(`${MAX_PHOTOS} photos au plus par poste`, true);
      messageNote(fichiers.length > 1 ? `Envoi de la photo ${i + 1} sur ${fichiers.length}` : 'Envoi de la photo');
      let image;
      try {
        image = await reduire(f);
      } catch {
        return messageNote(`« ${f.name} » ne se lit pas : choisissez une photo JPEG, PNG ou WebP`, true);
      }
      try {
        const r = await envoyer(`/api/admin/photos/${lot}/${p.id}`, 'POST', image, 'image/jpeg');
        noter(r.lot, r.poste, r.note);
      } catch (err) {
        return messageNote(err.message, true);
      }
    }
    messageNote(fichiers.length > 1 ? `${fichiers.length} photos ajoutées` : 'Photo ajoutée');
  });

  // ------------------------------------------------------------------ paramètres : postes du tableau d'avancement
  const ICONE_HAUT = icone('<path d="m6 15 6-6 6 6"/>'), ICONE_BAS = icone('<path d="m6 9 6 6 6-6"/>');
  const reglagesModifies = () => reglages !== null && JSON.stringify(reglages) !== JSON.stringify(postes);
  const usage = (id) => villasData.filter((v) => (valeurs[v.lot] || {})[id] != null).length;
  const messageReglages = (t, erreur = false) => { $('#etatReglages').textContent = t; $('#etatReglages').classList.toggle('erreur', erreur); };
  function ouvrirReglages() {
    if (reglages) return;
    if (aEnregistrer() && !confirm('Des changements ne sont pas enregistrés. Les abandonner ?')) return;
    brouillon = Object.assign({}, valeurs[villa] || {}); brouillonSuivi = suiviSauve(villa); remplirVente(); rendreSuivi(); alertes();
    reglages = postes.map((p) => ({ ...p }));
    $('#vueVilla').hidden = true; $('#reglages').hidden = false;
    $('#ouvrirReglages').setAttribute('aria-current', 'true');
    rendreReglages(); cote(); messageReglages('');
    chargerComptes();
  }
  function fermerReglages() { // false si l'on garde la page ouverte (brouillon non publié)
    if (reglagesModifies() && !confirm("La liste des postes n'est pas publiée. L'abandonner ?")) return false;
    reglages = null;
    $('#reglages').hidden = true; $('#vueVilla').hidden = false;
    $('#ouvrirReglages').setAttribute('aria-current', 'false');
    return true;
  }
  function rendreReglages() {
    const ids = new Set(postes.map((p) => p.id));
    $('#listeReglages').innerHTML = reglages.map((p, i) => {
      const n = p.id ? usage(p.id) : 0, d = postes.find((x) => x.id === p.id);
      const etat = !p.id || !ids.has(p.id) ? '<span class="usage nouveau">Nouveau</span>' : `<span class="usage">${n ? `${n} villa${n > 1 ? 's' : ''} renseignée${n > 1 ? 's' : ''}` : 'Aucune saisie'}</span>`;
      return `<li class="reglage${d && JSON.stringify(d) === JSON.stringify(p) ? '' : ' modifie'}" data-i="${i}"><span class="n">${deux(i + 1)}</span>` +
        `<input class="nom" maxlength="80" value="${esc(p.nom)}" aria-label="Nom du poste ${i + 1}">` +
        `<select class="compte" aria-label="Façon de compter le poste ${i + 1}"><option value="pct">Pourcentage</option><option value="nb">Nombre d'éléments</option></select>` +
        `<input class="quantite" type="number" inputmode="numeric" min="1" max="99" step="1" value="${p.quantite || ''}" aria-label="Nombre d'éléments du poste ${i + 1}"${p.quantite ? '' : ' hidden'}>` +
        etat + `<span class="ordre"><button type="button" class="effacer monter" aria-label="Monter le poste ${i + 1}"${i ? '' : ' disabled'}>${ICONE_HAUT}</button>` +
        `<button type="button" class="effacer descendre" aria-label="Descendre le poste ${i + 1}"${i < reglages.length - 1 ? '' : ' disabled'}>${ICONE_BAS}</button>` +
        `<button type="button" class="effacer retirer" aria-label="Retirer le poste ${i + 1}">${ICONE_EFFACER}</button></span></li>`;
    }).join('');
    $('#listeReglages').querySelectorAll('.compte').forEach((sel, i) => { sel.value = reglages[i].quantite ? 'nb' : 'pct'; });
    const m = reglagesModifies();
    $('#publierReglages').disabled = $('#annulerReglages').disabled = !m;
    if (m) messageReglages(`${reglages.length} postes · non publiés`); else messageReglages(`${postes.length} postes publiés`);
  }
  const iDe = (el) => Number(el.closest('[data-i]').dataset.i);
  $('#listeReglages').addEventListener('input', (e) => {
    const p = reglages[iDe(e.target)];
    if (e.target.classList.contains('nom')) p.nom = e.target.value;
    else if (e.target.classList.contains('quantite')) { const q = Number(e.target.value); if (Number.isInteger(q) && q >= 1 && q <= 99) p.quantite = q; else return; }
    else return;
    e.target.closest('li').classList.toggle('modifie', JSON.stringify(postes.find((x) => x.id === p.id)) !== JSON.stringify(p));
    const m = reglagesModifies();
    $('#publierReglages').disabled = $('#annulerReglages').disabled = !m;
    messageReglages(m ? `${reglages.length} postes · non publiés` : `${postes.length} postes publiés`);
  });
  $('#listeReglages').addEventListener('change', (e) => {
    if (!e.target.classList.contains('compte')) return;
    const i = iDe(e.target), p = reglages[i];
    if (e.target.value === 'nb') p.quantite = p.quantite || 1; else delete p.quantite;
    rendreReglages();
    if (p.quantite) $(`[data-i="${i}"] .quantite`).focus();
  });
  $('#listeReglages').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const i = iDe(b), p = reglages[i];
    if (b.classList.contains('monter') && i > 0) [reglages[i - 1], reglages[i]] = [reglages[i], reglages[i - 1]];
    else if (b.classList.contains('descendre') && i < reglages.length - 1) [reglages[i + 1], reglages[i]] = [reglages[i], reglages[i + 1]];
    else if (b.classList.contains('retirer')) {
      const n = p.id ? usage(p.id) : 0;
      if (reglages.length === 1) return messageReglages('Il faut au moins un poste', true);
      if (n && !confirm(`« ${p.nom} » est renseigné sur ${n} villa${n > 1 ? 's' : ''}. Le retirer ? Ses chiffres sont gardés : ils reviennent si le poste est remis.`)) return;
      reglages.splice(i, 1);
    } else return;
    rendreReglages();
  });
  $('#ajouterPoste').addEventListener('click', () => {
    if (reglages.length >= 60) return messageReglages('60 postes au plus', true);
    reglages.push({ nom: 'Nouveau poste' });
    rendreReglages();
    const champ = $(`[data-i="${reglages.length - 1}"] .nom`); champ.focus(); champ.select();
  });
  $('#listeDepart').addEventListener('click', async () => {
    try {
      const { depart } = await lireJson('/api/admin/postes');
      if (reglagesModifies() && !confirm('Remplacer la liste en cours par la liste de départ ?')) return;
      reglages = depart.map((p) => ({ ...p })); rendreReglages();
    } catch (err) { messageReglages(err.message, true); }
  });
  $('#annulerReglages').addEventListener('click', () => { reglages = postes.map((p) => ({ ...p })); rendreReglages(); });
  $('#publierReglages').addEventListener('click', async () => {
    const vide = reglages.findIndex((p) => !p.nom.trim());
    if (vide >= 0) { messageReglages(`Le poste ${deux(vide + 1)} n'a pas de nom`, true); $(`[data-i="${vide}"] .nom`).focus(); return; }
    $('#publierReglages').disabled = true;
    try {
      const r = await envoyer('/api/admin/postes', 'PUT', { postes: reglages.map((p) => ({ ...p, nom: p.nom.trim() })) });
      postes = r.postes;
      ({ lots: valeurs, maj } = await lireJson('/api/avancement')); // chiffres ramenés au maximum si un poste a changé de façon de compter
      reglages = null;
      const lot = villa; villa = null; choisir(lot); // la saisie reprend la nouvelle liste
      ouvrirReglages(); // et la page Paramètres reste ouverte, sur la liste publiée
      messageReglages(`${postes.length} postes publiés : le site et la saisie les utilisent`);
    } catch (err) {
      messageReglages(err.message, true);
      $('#publierReglages').disabled = false;
    }
  });
  $('#ouvrirReglages').addEventListener('click', ouvrirReglages);

  // ------------------------------------------------------------------ planning et prestataires : un seul brouillon par villa, un seul PUT
  const jours = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5); // dates 'AAAA-MM-JJ', lues toutes deux en UTC
  const court = (iso) => iso.split('-').reverse().join('/');
  const cle = (x) => JSON.stringify(x, (k, v) => (Number.isNaN(v) ? 'NaN' : v)); // NaN = montant illisible, distinct de vide
  // suivi d'un poste, toujours complet et dans le même ordre de clés (la comparaison se fait sur le texte JSON)
  const suiviDe = (lot, id) => {
    const x = (suivi[lot] || {})[id] || {}, e = x.echeances || [];
    return { entreprise: x.entreprise || '', debut: x.debut || null, fin: x.fin || null, montant: x.montant ?? null,
      echeances: parts.map((_, i) => ({ date: (e[i] || {}).date || null, paye: Boolean((e[i] || {}).paye), payeLe: (e[i] || {}).payeLe || null })) };
  };
  const VIDE = cle(suiviDe(null, null));
  function suiviSauve(lot) { const b = {}; for (const p of postes) b[p.id] = suiviDe(lot, p.id); return b; }
  const suiviCourant = (lot, id) => (lot === villa && brouillonSuivi[id]) || suiviDe(lot, id);
  function suiviModifies() { return villa === null ? [] : postes.filter((p) => brouillonSuivi[p.id] && cle(brouillonSuivi[p.id]) !== cle(suiviDe(villa, p.id))); }

  // retards d'une villa : postes dont la fin est passée sans être terminés, échéances prestataires dépassées, prochain paiement client
  function retards(lot) {
    const t = aujourdhui(), vals = valsDe(lot), r = { postes: [], echeances: [], client: null };
    for (const p of postes) {
      const s = suiviCourant(lot, p.id);
      if (s.fin && t > s.fin && (pct(p, vals[p.id]) || 0) < 100) r.postes.push({ p, j: jours(s.fin, t) });
      s.echeances.forEach((e, i) => { if (e.date && e.date < t && !e.paye) r.echeances.push({ p, i, e }); });
    }
    if (prochainEnRetard(lot)) r.client = prochainDe(lot);
    return r;
  }
  function etatPlanning(s, k) {
    const t = aujourdhui();
    if (k != null && k >= 100) return ['fini', 'Terminé'];
    if (s.fin && t > s.fin) return ['retard', `En retard · ${jours(s.fin, t)} j`];
    if (s.debut && t > s.debut && !k) return ['attente', 'Non démarré'];
    if (!s.debut && !s.fin) return ['nr', 'Sans dates'];
    return k > 0 ? ['cours', 'En cours'] : ['avenir', 'À venir'];
  }

  // bandeau sous l'en-tête, visible sur tous les volets
  function alertes() {
    if (villa === null) return;
    const r = retards(villa), o = (reserves[villa] || []).filter((x) => x.statut === 'ouverte').length, l = [];
    if (r.postes.length) l.push(`<b>En retard sur le planning</b> ${r.postes.map((x) => `${esc(x.p.nom)} (${x.j} j)`).join(', ')}`);
    if (r.echeances.length) l.push(`<b>Échéances prestataires en retard</b> ${r.echeances.map((x) => `${esc(x.p.nom)}, ${parts[x.i]} % prévu le ${court(x.e.date)}`).join(' ; ')}`);
    if (r.client) l.push(`<b>Prochain paiement client en retard</b> prévu le ${jour(r.client.date)}${r.client.montant ? ` · ${dh(r.client.montant)}` : ''}`);
    if (o) l.push(`<b>${o} réserve${o > 1 ? 's' : ''} ouverte${o > 1 ? 's' : ''}</b>`);
    const html = l.map((x) => `<p>${x}</p>`).join('');
    $('#alertes').hidden = !l.length;
    $('#alertes').classList.toggle('grave', l.length > (o ? 1 : 0));
    if ($('#alertes').innerHTML !== html) $('#alertes').innerHTML = html;
  }

  const ligneSuivi = (corps, p) => corps.querySelector(`[data-suivi="${CSS.escape(p.id)}"]`);
  const posteSuivi = (el) => postes.find((p) => p.id === el.closest('[data-suivi]').dataset.suivi);
  function rendreSuivi() { rendrePlanning(); rendrePrestataires(); barreSuivi(); }

  function rendrePlanning() {
    $('#lignesPlanning').innerHTML = postes.map((p, i) => {
      const s = brouillonSuivi[p.id], n = esc(p.nom);
      return `<tr data-suivi="${esc(p.id)}"><td class="n">${deux(i + 1)}</td><th scope="row">${n}</th>` +
        `<td><input class="entreprise" maxlength="80" autocomplete="off" value="${esc(s.entreprise)}" aria-label="Entreprise : ${n}"></td>` +
        `<td><input type="date" class="debut" value="${s.debut || ''}" aria-label="Début : ${n}"></td>` +
        `<td><input type="date" class="fin" value="${s.fin || ''}" aria-label="Fin : ${n}"></td>` +
        '<td class="duree"></td><td class="avance"></td><td><span class="etat"></span></td></tr>';
    }).join('');
    for (const p of postes) lignePlanning(p);
  }
  function lignePlanning(p) {
    const tr = ligneSuivi($('#lignesPlanning'), p), s = brouillonSuivi[p.id], k = pct(p, brouillon[p.id]), [cls, txt] = etatPlanning(s, k);
    const d = s.debut && s.fin ? jours(s.debut, s.fin) + 1 : null;
    tr.querySelector('.duree').textContent = d == null ? '—' : d >= 1 ? `${d} j` : 'Fin avant le début';
    tr.querySelector('.avance').textContent = k == null ? '—' : `${k} %`;
    const e = tr.querySelector('.etat'); e.className = `etat ${cls}`; e.textContent = txt;
    tr.classList.toggle('modifie', cle(s) !== cle(suiviDe(villa, p.id)));
  }

  // montants des échéances : arrondis au dirham, la dernière prend le reste (la somme fait le marché)
  const montantsEcheances = (m) => { const a = parts.slice(0, -1).map((k) => Math.round(m * k / 100)); return [...a, m - a.reduce((x, y) => x + y, 0)]; };
  function rendrePrestataires() {
    $('#lignesPrestataires').innerHTML = postes.map((p, i) => {
      const s = brouillonSuivi[p.id], n = esc(p.nom);
      return `<tr data-suivi="${esc(p.id)}"><td class="n">${deux(i + 1)}</td><th scope="row">${n}<small class="entreprise">${s.entreprise ? esc(s.entreprise) : 'Entreprise non renseignée'}</small></th>` +
        `<td><input class="montant" inputmode="numeric" autocomplete="off" placeholder="0" value="${Number.isInteger(s.montant) ? nf(s.montant) : ''}" aria-label="Montant du marché en dirhams : ${n}"></td>` +
        parts.map((k, j) => `<td class="echeance" data-j="${j}"><span class="part"></span>` +
          `<input type="date" value="${s.echeances[j].date || ''}" aria-label="Échéance de ${k} %, date prévue : ${n}">` +
          `<label class="paye"><input type="checkbox"${s.echeances[j].paye ? ' checked' : ''} aria-label="Échéance de ${k} % payée : ${n}"><span></span></label></td>`).join('') + '</tr>';
    }).join('');
    for (const p of postes) lignePrestataire(p);
  }
  function lignePrestataire(p) {
    const tr = ligneSuivi($('#lignesPrestataires'), p), s = brouillonSuivi[p.id], t = aujourdhui();
    for (const td of tr.querySelectorAll('.echeance')) {
      const j = Number(td.dataset.j), e = s.echeances[j];
      td.querySelector('.part').textContent = `${parts[j]} % · ${Number.isInteger(s.montant) ? dh(montantsEcheances(s.montant)[j]) : '—'}`;
      td.querySelector('.paye span').textContent = e.paye && e.payeLe ? `Payé le ${court(e.payeLe)}` : 'Payé';
      td.classList.toggle('retard', Boolean(e.date && e.date < t && !e.paye));
    }
    tr.classList.toggle('modifie', cle(s) !== cle(suiviDe(villa, p.id)));
    totalMarches();
  }
  function totalMarches() {
    let marche = 0, regle = 0;
    for (const p of postes) {
      const s = brouillonSuivi[p.id];
      if (!Number.isInteger(s.montant)) continue;
      marche += s.montant;
      s.echeances.forEach((e, j) => { if (e.paye) regle += montantsEcheances(s.montant)[j]; });
    }
    $('#totalMarches').textContent = marche ? `Marchés ${dh(marche)} · payé ${dh(regle)} · reste ${dh(marche - regle)}` : 'Aucun montant de marché renseigné';
  }

  const messageSuivi = (t, aEnr = false, erreur = false) => document.querySelectorAll('.etat-suivi').forEach((m) => {
    m.textContent = t; m.classList.toggle('a-enregistrer', aEnr); m.classList.toggle('erreur', erreur);
  });
  function barreSuivi() {
    const c = suiviModifies().length;
    document.querySelectorAll('.annuler-suivi, .enregistrer-suivi').forEach((b) => { b.disabled = !c; });
    messageSuivi(c ? `${c} poste${c > 1 ? 's' : ''} modifié${c > 1 ? 's' : ''} · non enregistré${c > 1 ? 's' : ''}` : 'Planning et prestataires enregistrés', c > 0);
  }
  const apresSaisieSuivi = (p) => { lignePlanning(p); lignePrestataire(p); barreSuivi(); alertes(); cote(); };

  $('#lignesPlanning').addEventListener('input', (e) => {
    const p = posteSuivi(e.target), s = brouillonSuivi[p.id], c = e.target.classList;
    if (c.contains('entreprise')) s.entreprise = e.target.value.trim();
    else if (c.contains('debut')) s.debut = e.target.value || null;
    else if (c.contains('fin')) s.fin = e.target.value || null;
    apresSaisieSuivi(p);
  });
  const saisiePrestataire = (e) => {
    const p = posteSuivi(e.target), s = brouillonSuivi[p.id], td = e.target.closest('.echeance');
    if (e.target.classList.contains('montant')) { const n = lireDh(e.target.value); if (Number.isNaN(n) || n === 0 || n > 1e10) return; s.montant = n; }
    else if (!td) return;
    else {
      const j = Number(td.dataset.j), x = s.echeances[j];
      if (e.target.type === 'date') x.date = e.target.value || null;
      else { x.paye = e.target.checked; x.payeLe = x.paye ? suiviDe(villa, p.id).echeances[j].payeLe || aujourdhui() : null; }
    }
    apresSaisieSuivi(p);
  };
  $('#lignesPrestataires').addEventListener('input', saisiePrestataire);
  $('#lignesPrestataires').addEventListener('change', (e) => {
    if (e.target.type === 'checkbox') return saisiePrestataire(e);
    if (!e.target.classList.contains('montant')) return;
    const n = lireDh(e.target.value), s = brouillonSuivi[posteSuivi(e.target).id];
    if (Number.isInteger(n) && n > 0) e.target.value = nf(n);
    else if (n !== null) e.target.value = Number.isInteger(s.montant) ? nf(s.montant) : ''; // illisible : retour au dernier montant valide
  });
  document.querySelectorAll('.annuler-suivi').forEach((b) => b.addEventListener('click', () => {
    brouillonSuivi = suiviSauve(villa); rendreSuivi(); alertes(); cote();
  }));
  document.querySelectorAll('.enregistrer-suivi').forEach((b) => b.addEventListener('click', async () => {
    const lot = villa, corps = {};
    for (const p of suiviModifies()) {
      const s = brouillonSuivi[p.id];
      if (s.debut && s.fin && s.fin < s.debut) return messageSuivi(`${p.nom} : la date de fin est avant le début`, true, true);
      if (s.montant !== null && !(Number.isInteger(s.montant) && s.montant >= 1 && s.montant <= 1e10)) return messageSuivi(`${p.nom} : montant du marché en dirhams, chiffres seulement`, true, true);
      corps[p.id] = cle(s) === VIDE ? null : s; // poste remis à vide : sa ligne est supprimée
    }
    document.querySelectorAll('.annuler-suivi, .enregistrer-suivi').forEach((x) => { x.disabled = true; });
    try {
      const r = await envoyer(`/api/admin/suivi/${lot}`, 'PUT', { postes: corps });
      const m = Object.assign({}, suivi[r.lot], r.suivi);
      for (const id of Object.keys(corps)) if (corps[id] === null) delete m[id];
      suivi[r.lot] = m;
      if (r.lot !== villa) return;
      brouillonSuivi = suiviSauve(villa); rendreSuivi(); alertes(); cote();
      messageSuivi(`Villa ${deux(villa)} : planning et prestataires enregistrés`);
    } catch (err) {
      barreSuivi(); messageSuivi(err.message, true, true);
    }
  }));

  // ------------------------------------------------------------------ réserves : défauts et modifications, photos avant et après
  const NATURES = { defaut: 'Défaut', modification: 'Modification à faire' };
  const MAX_PHOTOS_RESERVE = 6; // par moment, comme le serveur
  let cibleReserve = null; // { id, moment } de la bande qui reçoit les photos choisies
  const nomPoste = (id) => (id == null ? 'Toute la villa' : (postes.find((p) => p.id === id) || { nom: 'Poste retiré' }).nom);
  const reserveDe = (id) => (reserves[villa] || []).find((x) => x.id === id);
  const messageReserve = (t, erreur = false) => { $('#etatReserve').textContent = t; $('#etatReserve').classList.toggle('erreur', erreur); };
  const bandePhotos = (x, m) => {
    const ids = (x.photos || {})[m] || [], titre = m === 'avant' ? 'Avant' : 'Après correction';
    return `<div class="photos-entete"><h3>${titre}</h3><span class="meta">${ids.length} sur ${MAX_PHOTOS_RESERVE}</span></div><div class="photos">` +
      ids.map((id, i) => `<figure data-photo="${id}"><a href="/api/admin/reserves/photos/${id}" target="_blank" rel="noopener">` +
        `<img src="/api/admin/reserves/photos/${id}" alt="${titre}, photo ${i + 1}" loading="lazy"></a>` +
        `<button type="button" class="retirer" aria-label="Supprimer la photo ${titre.toLowerCase()} ${i + 1}">${ICONE_EFFACER}</button></figure>`).join('') +
      (ids.length < MAX_PHOTOS_RESERVE ? `<button type="button" class="ajouter-photo" data-moment="${m}">${ICONE_PLUS}<span>Ajouter des photos</span></button>` : '') + '</div>';
  };
  function rendreReserves() {
    const liste = reserves[villa] || [];
    $('#listeReserves').innerHTML = liste.length ? liste.map((x) => `<li class="reserve${x.statut === 'levee' ? ' levee' : ''}" data-reserve="${x.id}">` +
      `<div class="reserve-haut"><span class="badge ${x.nature === 'defaut' ? 'defaut' : 'modif'}">${NATURES[x.nature] || esc(x.nature)}</span><b>${esc(nomPoste(x.poste))}</b>` +
      `<span class="statut">${x.statut === 'levee' ? `Levée le ${dateHeure(x.leveLe)}${x.levePar ? ` par ${esc(x.levePar)}` : ''}` : 'Ouverte'}</span></div>` +
      `<p class="reserve-texte">${esc(x.description)}</p><p class="meta">Signalée par ${esc(x.creePar)} le ${dateHeure(x.creeLe)}</p>` +
      bandePhotos(x, 'avant') + bandePhotos(x, 'apres') +
      `<div class="reserve-actions"><button class="bouton" type="button" data-action="statut">${x.statut === 'levee' ? 'Rouvrir' : 'Lever la réserve'}</button>` +
      '<button class="bouton lien" type="button" data-action="supprimer">Supprimer</button></div></li>').join('')
      : '<li class="vide">Aucune réserve pour cette villa</li>';
  }
  const apresReserves = (r, texte) => { reserves[r.lot] = r.reserves; if (r.lot !== villa) return; rendreReserves(); alertes(); messageReserve(texte); };

  $('#formReserve').addEventListener('submit', async (e) => {
    e.preventDefault();
    const description = $('#descriptionReserve').value.trim();
    if (!description) { messageReserve('Décrivez le défaut ou la modification', true); $('#descriptionReserve').focus(); return; }
    try {
      const r = await envoyer(`/api/admin/reserves/${villa}`, 'POST', { poste: $('#posteReserve').value || null, nature: $('#natureReserve').value, description });
      $('#descriptionReserve').value = '';
      apresReserves(r, 'Réserve ajoutée');
    } catch (err) { messageReserve(err.message, true); }
  });
  $('#listeReserves').addEventListener('click', async (e) => {
    const li = e.target.closest('[data-reserve]');
    if (!li) return;
    const x = reserveDe(Number(li.dataset.reserve)), b = e.target.closest('button');
    if (!x || !b) return;
    try {
      if (b.classList.contains('ajouter-photo')) { cibleReserve = { id: x.id, moment: b.dataset.moment }; $('#fichiersReserve').click(); }
      else if (b.classList.contains('retirer')) {
        if (confirm('Supprimer cette photo ?')) apresReserves(await envoyer(`/api/admin/reserves/photos/${b.closest('[data-photo]').dataset.photo}`, 'DELETE'), 'Photo supprimée');
      } else if (b.dataset.action === 'statut') {
        const statut = x.statut === 'levee' ? 'ouverte' : 'levee';
        apresReserves(await envoyer(`/api/admin/reserves/item/${x.id}`, 'PUT', { statut }), statut === 'levee' ? 'Réserve levée' : 'Réserve rouverte');
      } else if (b.dataset.action === 'supprimer') {
        if (confirm(`Supprimer cette réserve (${nomPoste(x.poste)}) et ses photos ?`)) apresReserves(await envoyer(`/api/admin/reserves/item/${x.id}`, 'DELETE'), 'Réserve supprimée');
      }
    } catch (err) { messageReserve(err.message, true); }
  });
  $('#fichiersReserve').addEventListener('change', async (e) => {
    const fichiers = [...e.target.files], c = cibleReserve;
    e.target.value = '';
    if (!c) return;
    for (const [i, f] of fichiers.entries()) {
      const x = Object.values(reserves).flat().find((y) => y.id === c.id);
      if (x && ((x.photos || {})[c.moment] || []).length >= MAX_PHOTOS_RESERVE) return messageReserve(`${MAX_PHOTOS_RESERVE} photos au plus avant et après correction`, true);
      messageReserve(fichiers.length > 1 ? `Envoi de la photo ${i + 1} sur ${fichiers.length}` : 'Envoi de la photo');
      let image;
      try { image = await reduire(f); } catch { return messageReserve(`« ${f.name} » ne se lit pas : choisissez une photo JPEG, PNG ou WebP`, true); }
      try { apresReserves(await envoyer(`/api/admin/reserves/item/${c.id}/photos/${c.moment}`, 'POST', image, 'image/jpeg'), ''); } catch (err) { return messageReserve(err.message, true); }
    }
    messageReserve(fichiers.length > 1 ? `${fichiers.length} photos ajoutées` : 'Photo ajoutée');
  });

  // ------------------------------------------------------------------ PV de réception
  const MAX_DOCUMENT = 4 * 1024 * 1024; // limite du relais Vercel
  const TYPES_DOCUMENT = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
  const taille = (o) => (o < 1048576 ? `${Math.max(1, Math.round(o / 1024))} Ko` : `${(o / 1048576).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} Mo`);
  const messageDocument = (t, erreur = false) => { $('#etatDocument').textContent = t; $('#etatDocument').classList.toggle('erreur', erreur); };
  function rendreDocuments() {
    const liste = documents[villa] || [];
    $('#documents').innerHTML = liste.length ? liste.map((d) => `<li data-document="${d.id}"><span class="doc"><a href="/api/admin/documents/${d.id}" target="_blank" rel="noopener">${esc(d.nom)}</a>` +
      `<small>${dateHeure(d.creeLe)} · ${esc(d.creePar)} · ${taille(d.taille)}</small></span>` +
      `<button type="button" class="effacer" aria-label="Supprimer ${esc(d.nom)}">${ICONE_EFFACER}</button></li>`).join('')
      : '<li class="vide">Aucun PV pour cette villa</li>';
  }
  $('#ajouterDocument').addEventListener('click', () => $('#fichierDocument').click());
  $('#fichierDocument').addEventListener('change', async (e) => {
    const f = e.target.files[0], lot = villa;
    e.target.value = '';
    if (!f) return;
    if ((documents[lot] || []).length >= 20) return messageDocument('20 documents au plus par villa', true);
    let corps = f, type = f.type;
    if (!TYPES_DOCUMENT.includes(type)) { // photo HEIC ou autre : convertie en JPEG
      if (!type.startsWith('image/')) return messageDocument('Le PV doit être un PDF ou une photo (JPEG, PNG, WebP)', true);
      try { corps = await reduire(f); type = 'image/jpeg'; } catch { return messageDocument(`« ${f.name} » ne se lit pas : choisissez un PDF ou une photo JPEG`, true); }
    }
    if (corps.size > MAX_DOCUMENT) return messageDocument(`« ${f.name} » pèse ${taille(corps.size)} : 4 Mo au plus. Compressez le PDF ou envoyez une photo.`, true);
    messageDocument('Envoi du PV');
    try {
      const r = await envoyer(`/api/admin/documents/${lot}?nom=${encodeURIComponent(f.name.slice(0, 120))}`, 'POST', corps, type);
      documents[r.lot] = r.documents;
      if (r.lot === villa) rendreDocuments();
      messageDocument('PV ajouté');
    } catch (err) { messageDocument(err.message, true); }
  });
  $('#documents').addEventListener('click', async (e) => {
    const b = e.target.closest('.effacer');
    if (!b) return;
    const id = Number(b.closest('[data-document]').dataset.document), d = (documents[villa] || []).find((x) => x.id === id);
    if (!d || !confirm(`Supprimer « ${d.nom} » ?`)) return;
    try {
      const r = await envoyer(`/api/admin/documents/${id}`, 'DELETE');
      documents[r.lot] = r.documents;
      if (r.lot === villa) rendreDocuments();
      messageDocument('PV supprimé');
    } catch (err) { messageDocument(err.message, true); }
  });

  // ------------------------------------------------------------------ historique des modifications de la villa
  let minuteurJournal = 0;
  function chargerJournal() { // regroupe les rafales (plusieurs photos envoyées d'affilée)
    clearTimeout(minuteurJournal);
    minuteurJournal = setTimeout(async () => {
      const lot = villa;
      if (lot === null || !permis('historique')) return;
      try {
        const r = await lireJson(`/api/admin/journal?lot=${lot}`);
        if (lot === villa) { journal = r.journal; rendreJournal(); }
      } catch {
        if (lot === villa) $('#journal').innerHTML = '<li class="vide">Historique indisponible pour le moment</li>';
      }
    }, 300);
  }
  function rendreJournal() {
    $('#journal').innerHTML = journal === null ? '<li class="vide">Chargement de l\'historique</li>' : journal.length ? journal.map((x) => {
      const d = new Date(x.quand);
      return `<li><span class="quand">${d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' })} · ${deux(d.getHours())}:${deux(d.getMinutes())}</span>` +
        `<span class="qui">${esc(x.auteur)}</span><span class="quoi">${esc(x.quoi)}</span><span class="detail">${esc(x.detail)}</span></li>`;
    }).join('') : '<li class="vide">Aucune modification enregistrée pour cette villa</li>';
  }

  // ------------------------------------------------------------------ comptes : un nom d'utilisateur et un mot de passe par personne
  let comptes = [];
  const SECTIONS_ADMIN = [['travaux', 'Travaux'], ['planning', 'Planning'], ['prestataires', 'Prestataires'], ['reserves', 'Réserves et PV'], ['vente', 'Client et paiements'], ['historique', 'Historique'], ['postes', 'Liste des postes']];
  // une case cochée ou décochée : les accès du compte sont enregistrés aussitôt
  $('#comptes').addEventListener('change', async (e) => {
    if (!e.target.matches('[data-acces]')) return;
    const li = e.target.closest('li'), c = compteDe(e.target);
    const actif = li.querySelector('[data-acces=actif]').checked, sections = SECTIONS_ADMIN.map(([k]) => k).filter((k) => li.querySelector(`[data-acces="${k}"]`).checked);
    try {
      comptes = (await envoyer(`/api/admin/comptes/${encodeURIComponent(c.identifiant)}/acces`, 'PUT', { actif, sections })).comptes;
      rendreComptes(); messageComptes(`Accès de « ${c.identifiant} » enregistrés${actif ? '' : ' : compte désactivé'}`);
    } catch (err) { messageComptes(err.message, true); rendreComptes(); }
  });
  const messageComptes = (t, erreur = false) => { $('#etatComptes').textContent = t; $('#etatComptes').classList.toggle('erreur', erreur); };
  const jourHeure = (iso) => new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
  async function chargerComptes() {
    try {
      const r = await fetch('/api/admin/comptes', { cache: 'no-store' });
      if (r.status === 401) { sessionPerdue(); return; }
      if (!r.ok) throw new Error(`Comptes : ${r.status}`);
      comptes = (await r.json()).comptes; rendreComptes();
      $('#formCompte').hidden = monRole !== 'acces'; // seul le gestionnaire des accès ajoute des comptes
      $('#aideComptes').textContent = monRole === 'acces' ? "Vous gérez les accès : ajoutez un compte par personne, changez un mot de passe ou supprimez un compte. Un nouveau mot de passe ferme les sessions ouvertes de ce compte." : 'Changez ici votre mot de passe. Les comptes sont créés par le gestionnaire des accès.';
    } catch (err) { messageComptes(err.message, true); }
  }
  function rendreComptes() {
    $('#comptes').innerHTML = comptes.map((c) => {
      const lui = c.identifiant === moi, n = esc(c.identifiant);
      const reglage = monRole === 'acces' && c.role !== 'acces' ? `<span class="acces-compte" role="group" aria-label="Accès de ${n}">` +
        `<label class="actif-compte"><input type="checkbox" data-acces="actif"${c.actif ? ' checked' : ''}> Actif</label>` +
        SECTIONS_ADMIN.map(([k, t]) => `<label><input type="checkbox" data-acces="${k}"${c.sections.includes(k) ? ' checked' : ''}${c.actif ? '' : ' disabled'}> ${t}</label>`).join('') + '</span>' : '';
      return `<li data-compte="${n}" class="${c.actif === false ? 'desactive' : ''}"><span class="qui"><b>${n}</b>${c.actif === false ? '<span class="moi">· désactivé</span>' : ''}${lui ? '<span class="moi">(vous)</span>' : ''}${c.role === 'acces' ? '<span class="moi">· gère les accès</span>' : ''}<small>Créé le ${jourHeure(c.creeLe)}${c.creePar && c.creePar !== c.identifiant ? ` par ${esc(c.creePar)}` : ''}</small></span>` +
        `<button type="button" class="bouton changer-mdp">Nouveau mot de passe</button>` +
        (lui || monRole !== 'acces' ? '' : `<button type="button" class="bouton lien supprimer-compte">Supprimer</button>`) + reglage + '</li>';
    }).join('') || '<li class="vide">Aucun compte</li>';
  }
  const compteDe = (el) => comptes.find((c) => c.identifiant === el.closest('[data-compte]').dataset.compte);
  $('#comptes').addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const li = b.closest('li'), c = compteDe(b);
    if (b.classList.contains('changer-mdp')) { // champ en ligne pour le nouveau mot de passe
      if (li.querySelector('.changer')) return li.querySelector('.changer input').focus();
      const f = document.createElement('form'); f.className = 'changer'; f.noValidate = true;
      f.innerHTML = `<input type="password" maxlength="200" autocomplete="new-password" aria-label="Nouveau mot de passe : ${esc(c.identifiant)}" placeholder="8 caractères au moins">` +
        '<button class="bouton principal" type="submit">Enregistrer</button><button class="bouton annuler-mdp" type="button">Annuler</button>';
      li.append(f); f.querySelector('input').focus();
      return;
    }
    if (b.classList.contains('annuler-mdp')) { b.closest('.changer').remove(); return; }
    if (b.classList.contains('supprimer-compte')) {
      if (!confirm(`Supprimer le compte « ${c.identifiant} » ? Il ne pourra plus se connecter.`)) return;
      try { comptes = (await envoyer(`/api/admin/comptes/${encodeURIComponent(c.identifiant)}`, 'DELETE')).comptes; rendreComptes(); messageComptes(`Compte « ${c.identifiant} » supprimé`); } catch (err) { messageComptes(err.message, true); }
    }
  });
  $('#comptes').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target, c = compteDe(f), m = f.querySelector('input').value;
    if (m.length < 8) return messageComptes('Mot de passe : 8 caractères au moins', true);
    try {
      comptes = (await envoyer(`/api/admin/comptes/${encodeURIComponent(c.identifiant)}/mot-de-passe`, 'PUT', { motDePasse: m })).comptes;
      rendreComptes(); messageComptes(`Mot de passe de « ${c.identifiant} » changé`);
    } catch (err) { messageComptes(err.message, true); }
  });
  $('#formCompte').addEventListener('submit', async (e) => {
    e.preventDefault();
    const identifiant = $('#nouvelIdentifiant').value.trim(), motDePasse = $('#nouveauMdp').value;
    if (identifiant.length < 2) return messageComptes("Nom d'utilisateur : 2 à 40 caractères", true);
    if (motDePasse.length < 8) return messageComptes('Mot de passe : 8 caractères au moins', true);
    try {
      comptes = (await envoyer('/api/admin/comptes', 'POST', { identifiant, motDePasse })).comptes;
      $('#nouvelIdentifiant').value = ''; $('#nouveauMdp').value = '';
      rendreComptes(); messageComptes(`Compte « ${identifiant} » ajouté`);
    } catch (err) { messageComptes(err.message, true); }
  });

  addEventListener('beforeunload', (e) => { if (!sortie && (aEnregistrer() || descriptionModifiee() || reglagesModifies())) { e.preventDefault(); e.returnValue = ''; } });

  demarrer().catch((err) => {
    $('#connexion').hidden = false;
    $('#connexion .message').textContent = `Le serveur ne répond pas (${err.message}).`;
  });
})();
