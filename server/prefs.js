'use strict';
// One registry for every preference: label, default, validation. The interface renders it, the server validates it.
// scope 'client' = applied by the interface (public/app.js, style.css); scope 'server' = applied when building requests.
const B = (id, scope, group, label, hint, def) => ({ id, scope, group, label, hint, type: 'bool', def });
const S = (id, scope, group, label, hint, def, choices) => ({ id, scope, group, label, hint, type: 'select', def, choices });
const N = (id, scope, group, label, hint, def, min, max, o = {}) => ({ id, scope, group, label, hint, type: 'num', def, min, max, ...o });
const T = (id, scope, group, label, hint, def, maxLen, o = {}) => ({ id, scope, group, label, hint, type: 'text', def, maxLen, ...o });

const GROUPS = [
  { id: 'look', label: 'Apparence' }, { id: 'behavior', label: 'Comportement' }, { id: 'gen', label: 'Réponses' },
  { id: 'code', label: 'Mode Code' }, { id: 'data', label: 'Performance et données' },
];

const OPTIONS = [
  // ---- Apparence ----
  S('theme', 'client', 'look', 'Thème', 'Palette générale.', 'dark', [['dark', 'Sombre'], ['black', 'Noir pur'], ['soft', 'Gris doux']]),
  S('accent', 'client', 'look', 'Couleur d\'accent', 'Curseur, liens, bouton d\'envoi.', 'grey', [['grey', 'Gris'], ['blue', 'Bleu'], ['green', 'Vert'], ['amber', 'Ambre'], ['rose', 'Rose']]),
  S('radius', 'client', 'look', 'Coins', 'Rayon des angles.', 'soft', [['sharp', 'Nets'], ['soft', 'Doux'], ['round', 'Arrondis']]),
  S('density', 'client', 'look', 'Densité', 'Espacement des messages.', 'normal', [['compact', 'Compacte'], ['normal', 'Normale'], ['airy', 'Aérée']]),
  S('fontFamily', 'client', 'look', 'Police de l\'interface', '', 'system', [['system', 'Système'], ['rounded', 'Arrondie'], ['serif', 'Avec empattements'], ['mono', 'Monospace']]),
  S('msgSize', 'client', 'look', 'Taille du texte des messages', 'Pour tout agrandir : ⌘ + et ⌘ −.', '15', [['13', '13 px'], ['14', '14 px'], ['15', '15 px'], ['16', '16 px'], ['17', '17 px'], ['18', '18 px']]),
  S('codeFont', 'client', 'look', 'Police du code', '', 'mono', [['mono', 'SF Mono'], ['menlo', 'Menlo'], ['monaco', 'Monaco'], ['courier', 'Courier New']]),
  N('codeSize', 'client', 'look', 'Taille du code', 'En pixels.', 13, 11, 18, { int: true }),
  S('contentWidth', 'client', 'look', 'Largeur de la conversation', '', 'normal', [['narrow', 'Étroite'], ['normal', 'Normale'], ['wide', 'Large'], ['full', 'Pleine largeur']]),
  S('logoSize', 'client', 'look', 'Taille du logo d\'accueil', '', 'large', [['small', 'Petit'], ['medium', 'Moyen'], ['large', 'Grand']]),
  B('showLogo', 'client', 'look', 'Afficher le logo d\'accueil', '', true),
  S('tabWidth', 'client', 'look', 'Largeur des onglets', '', 'normal', [['narrow', 'Étroits'], ['normal', 'Normaux'], ['wide', 'Larges']]),
  S('userBubble', 'client', 'look', 'Style de tes messages', '', 'card', [['card', 'Carte'], ['bar', 'Barre latérale'], ['plain', 'Sans fond']]),
  B('showProject', 'client', 'look', 'Afficher la ligne du projet', 'Sous la zone de saisie.', true),
  B('showTokenMeter', 'client', 'look', 'Afficher le compteur « Tokens »', 'Dans la zone de saisie.', true),
  B('showStats', 'client', 'look', 'Afficher les statistiques sous les réponses', 'Modèle, vitesse, tokens, durées.', true),
  B('showTime', 'client', 'look', 'Afficher l\'heure sous les messages', '', false),
  B('codeWrap', 'client', 'look', 'Retour à la ligne dans le code', 'Sinon, défilement horizontal.', false),
  B('syntaxColors', 'client', 'look', 'Coloration syntaxique', '', true),
  B('copyAlways', 'client', 'look', 'Bouton « Copier » toujours visible', 'Sinon, au survol du bloc de code.', true),
  B('thinkOpen', 'client', 'look', 'Déplier la réflexion des modèles', 'Pour DeepSeek-R1 et autres modèles qui réfléchissent.', false),
  B('toolDetailsOpen', 'client', 'look', 'Déplier les détails des actions du mode Code', '', false),
  B('autoScroll', 'client', 'look', 'Suivre la réponse pendant qu\'elle s\'écrit', '', true),
  B('animations', 'client', 'look', 'Animations', 'Désactive le clignotement et les transitions.', true),
  // ---- Comportement ----
  S('sendKey', 'client', 'behavior', 'Touche d\'envoi', '', 'enter', [['enter', 'Entrée'], ['mod', '⌘ + Entrée (Entrée = nouvelle ligne)']]),
  S('startMode', 'client', 'behavior', 'Mode au démarrage', '', 'last', [['last', 'Dernier utilisé'], ['build', 'Build'], ['plan', 'Plan'], ['code', 'Code']]),
  B('restoreTabs', 'client', 'behavior', 'Rouvrir les onglets au démarrage', '', true),
  B('focusInput', 'client', 'behavior', 'Replacer le curseur dans la zone de saisie après une réponse', '', true),
  B('preload', 'client', 'behavior', 'Précharger le modèle local au démarrage', 'La première réponse n\'attend pas le chargement.', true),
  S('healthEvery', 'client', 'behavior', 'Vérifier qu\'Ollama tourne', '', '15', [['15', 'Toutes les 15 s'], ['30', 'Toutes les 30 s'], ['60', 'Toutes les minutes'], ['0', 'Jamais']]),
  B('contextNotes', 'client', 'behavior', 'Prévenir quand l\'historique est raccourci ou le budget presque atteint', '', true),
  B('spellcheck', 'client', 'behavior', 'Correcteur orthographique dans la zone de saisie', '', false),
  B('confirmDelete', 'client', 'behavior', 'Confirmer avant de supprimer une session', '', true),
  B('confirmCloud', 'client', 'behavior', 'Prévenir à la première utilisation d\'un modèle cloud', 'Tes messages quittent alors ton Mac.', true),
  B('sound', 'client', 'behavior', 'Petit son à la fin d\'une réponse', '', false),
  B('notify', 'client', 'behavior', 'Notification quand une réponse se termine (fenêtre en arrière-plan)', '', false),
  // ---- Réponses (envoyées au modèle) ----
  S('language', 'server', 'gen', 'Langue des réponses', 'Automatique = celle de ta question.', 'auto', [['auto', 'Automatique'], ['fr', 'Français'], ['en', 'Anglais'], ['es', 'Espagnol'], ['de', 'Allemand'], ['it', 'Italien'], ['pt', 'Portugais'], ['ar', 'Arabe']]),
  S('tone', 'server', 'gen', 'Ton', '', 'neutral', [['neutral', 'Neutre'], ['casual', 'Décontracté'], ['formal', 'Formel']]),
  S('level', 'server', 'gen', 'Ton niveau', 'Adapte la profondeur des explications.', 'intermediate', [['beginner', 'Débutant'], ['intermediate', 'Intermédiaire'], ['expert', 'Expert']]),
  S('comments', 'server', 'gen', 'Commentaires dans le code', '', 'auto', [['auto', 'Au besoin'], ['many', 'Nombreux'], ['few', 'Rares'], ['none', 'Aucun']]),
  S('format', 'server', 'gen', 'Format des réponses', '', 'auto', [['auto', 'Libre'], ['bullets', 'Listes courtes'], ['prose', 'Texte continu'], ['tables', 'Tableaux quand utile']]),
  B('askClarify', 'server', 'gen', 'Poser une question si ta demande est ambiguë', '', false),
  B('includeDate', 'server', 'gen', 'Donner la date du jour au modèle', '', false),
  B('includeSystem', 'server', 'gen', 'Donner ton système au modèle (macOS, architecture)', '', false),
  T('custom', 'server', 'gen', 'Instructions personnalisées', 'Ajoutées à chaque conversation.', '', 2000, { multiline: true }),
  N('maxHistory', 'server', 'gen', 'Nombre max de messages envoyés au modèle', '0 = automatique. Moins de messages = réponses plus rapides.', 0, 0, 500, { int: true }),
  N('topP', 'server', 'gen', 'Top-p', 'Vide = valeur du modèle. Modèles locaux et API compatibles.', null, 0, 1, { nullable: true }),
  N('topK', 'server', 'gen', 'Top-k', 'Vide = valeur du modèle. Modèles locaux uniquement.', null, 1, 200, { nullable: true, int: true }),
  N('repeatPenalty', 'server', 'gen', 'Pénalité de répétition', 'Vide = valeur du modèle. Modèles locaux uniquement.', null, 0.5, 2, { nullable: true }),
  N('seed', 'server', 'gen', 'Graine aléatoire', 'Pour des réponses reproductibles. Vide = au hasard.', null, 0, 2147483647, { nullable: true, int: true }),
  N('numThread', 'server', 'gen', 'Threads de calcul', 'Vide = automatique. Laisser un cœur libre peut fluidifier l\'interface. Modèles locaux.', null, 1, 32, { nullable: true, int: true }),
  T('stop', 'server', 'gen', 'Séquences d\'arrêt', 'Une par ligne : la réponse s\'arrête avant.', '', 500, { multiline: true }),
  // ---- Mode Code ----
  N('maxSteps', 'server', 'code', 'Étapes maximum par demande', '', 15, 1, 50, { int: true }),
  N('cmdTimeout', 'server', 'code', 'Durée maximum d\'une commande (secondes)', '', 120, 5, 900, { int: true }),
  B('autoEdits', 'server', 'code', 'Autoriser les modifications de fichiers sans demander', 'Les commandes demandent toujours ton accord. Chaque modification reste annulable.', false),
  B('allowWrites', 'server', 'code', 'Autoriser la modification de fichiers', 'Désactivé = lecture seule.', true),
  B('allowCommands', 'server', 'code', 'Autoriser les commandes', 'Désactivé = aucune commande ne peut être lancée.', true),
  T('ignoreDirs', 'server', 'code', 'Dossiers ignorés en plus', 'Séparés par des virgules, ex. : coverage, .cache', '', 300),
  N('toolMaxChars', 'server', 'code', 'Taille max d\'un résultat d\'outil (caractères)', 'Vide = automatique selon le contexte.', null, 1000, 200000, { nullable: true, int: true }),
  // ---- Performance et données ----
  B('unloadOnQuit', 'server', 'data', 'Libérer la mémoire du modèle en quittant', 'Utile avec peu de RAM.', false),
  B('usageTracking', 'server', 'data', 'Enregistrer les statistiques d\'utilisation', 'Alimente la vue « Tokens ».', true),
  N('autoDeleteDays', 'server', 'data', 'Supprimer les sessions inactives depuis (jours)', '0 = jamais. Suppression définitive, au démarrage.', 0, 0, 3650, { int: true }),
  B('exportStats', 'server', 'data', 'Inclure les statistiques dans les exports', '', false),
  S('titleMode', 'server', 'data', 'Titre des nouvelles sessions', '', 'first', [['first', 'Début du premier message'], ['date', 'Date et heure']]),
];

const BY_ID = new Map(OPTIONS.map((o) => [o.id, o]));
const defaults = () => Object.fromEntries(OPTIONS.map((o) => [o.id, o.def]));

function check(o, v) {
  if (o.type === 'bool') { if (typeof v !== 'boolean') throw new Error(`« ${o.label} » : oui ou non attendu`); return v; }
  if (o.type === 'select') { if (!o.choices.some(([k]) => k === String(v))) throw new Error(`« ${o.label} » : valeur inconnue`); return String(v); }
  if (o.type === 'text') { if (typeof v !== 'string' || v.length > o.maxLen) throw new Error(`« ${o.label} » : texte trop long (max ${o.maxLen})`); return v; }
  if ((v === null || v === '') && o.nullable) return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < o.min || n > o.max) throw new Error(`« ${o.label} » : entre ${o.min} et ${o.max}`);
  return o.int ? Math.round(n) : n;
}

// Returns a complete, valid preference object. Unknown ids are ignored; invalid values are refused.
function sanitize(patch, current) {
  const out = { ...defaults(), ...(current || {}) };
  for (const [id, v] of Object.entries(patch || {})) { const o = BY_ID.get(id); if (o) out[id] = check(o, v); }
  return out;
}
const schema = () => ({ groups: GROUPS, options: OPTIONS });
const lines = (s) => String(s || '').split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 8);

module.exports = { OPTIONS, GROUPS, defaults, sanitize, schema, lines };
