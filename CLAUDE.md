# CLAUDE.md — JukeBox_DnD

## Vue d'ensemble du projet

**JukeBox_DnD** est une application desktop de gestion de musique d'ambiance pour des sessions de jeu de rôle (D&D et autres). Elle permet de charger des pistes audio, de les organiser en playlists, et de gérer des *versions* d'une même piste (ex : `calm`, `combat`, `tension`) avec transitions crossfade. L'application est utilisée en live pendant les sessions, donc la fiabilité et la réactivité sont critiques.

**Utilisateurs cibles :** le développeur (Linux + Windows, dual-boot) et un ami joueur (Windows uniquement).

---

## Stack technique actuelle (Electron)

```
electron/main.cjs       → Processus principal (CJS, IPC handlers, BrowserWindow)
electron/preload.cjs    → contextBridge → window.electronAPI
backend/*.js            → Modules ESM : AudioManager, Track, DatabaseManager, FileManager
frontend/               → Vanilla JS ESM, bundlé par Vite → dist/
```

- `"type": "module"` dans package.json → ESM par défaut, sauf les `.cjs` d'Electron
- Données persistées dans `app.getPath('userData')` : `data.json` + dossier `music/`
- DB schema v2.0 : `library[]` (pistes) + `playlists[]` (IDs de tracks)
- Champs optionnels sur un track (ajout additif, pas de migration requise) : `tags: string[]` — toujours lire via `track.tags || []`
- Durée de fondu d'un track (depuis #28) : `crossfadeDurationSeconds` (0–10 s, défaut 5 s, voir `backend/crossfadeDuration.js` ; **0 = aucun fondu** : changement de version, pause, reprise et mute immédiats). L'ancien `crossfadeDurationPercent` (#17) n'est plus écrit, seulement lu pour migrer : sa conversion exige la durée réelle du fichier (absente de `data.json`), donc elle se fait au premier chargement Howler de la piste (`Track._migrateLegacyCrossfade` → persistée via `updateTrack`, qui retire l'ancien champ) ou à l'ouverture de la modal d'édition (métadonnées audio). Même calcul que l'ancien fondu (% × durée, borné 0,5–5 s) : la durée entendue ne change pas
- Versions découpées (depuis #24) : `segments: { version: { start, end } }` (secondes), toujours lu via `track.segments || {}`. Les versions découpées d'un même fichier pointent sur sa copie (`music/<id>_source<ext>`, puis `_source_2`…) ; une piste peut découper **plusieurs fichiers** (#45). Une « source » n'est jamais stockée : `sourceGroups(track)` regroupe les versions découpées par `localPath`. Le fichier d'une version entière peut aussi être découpé (#53) : bouton « ✂ nom » du Découpage (`wholeVersionFiles()`), `updateSources()` accepte son `localPath` ; la version entière est **conservée** en plus des plages (elles ne peuvent pas porter son nom). Création/retouche par `persistSources()` (copie → enregistrement → suppression des fichiers devenus inutiles ; refus → copies supprimées) et `DatabaseManager.updateSources()` (rejette un `localPath` étranger ou de version entière, rejet atomique) ; l'ordre des versions de la piste est conservé (#55), les nouvelles versions viennent en fin. Ne supprimer un fichier que si `isPathSharedByOtherVersion` (`backend/segments.js`) est faux, ou via `unusedPaths()`. Lecture par sprite Howler `segment` ; temps/durée/seek de `Track` relatifs au segment ; **jamais borner un segment sur `howl.duration()`** (#49) : en HTML5 c'est une estimation, fausse pour un MP3 VBR sans en-tête Xing (120 s annoncées 49,7 s), qui réduisait une version à rien ; les bornes viennent du Découpage (fichier décodé en entier). Un tel fichier ne se positionne pas non plus au-delà de la durée estimée tant qu'elle n'a pas grandi à la lecture ; un changement de version reprend à la **même position relative** dans la cible (#44 : plus au début du segment)
- Ordre des versions (depuis #67) : `versionOrder: string[]` optionnel (ajout additif, sans migration), toujours lu via `versionNames(track)` (`backend/versionOrder.js`) ou `Track.versionNames`, **jamais `Object.keys(localPaths)` quand l'ordre compte** : JavaScript place les clés entières (« 1 », « 2 ») en premier. Une version non citée vient en fin ; sans le champ, ordre des clés
- Renommage (depuis #69) : titre et noms de version modifiables dans la modal ✏️. Un nom de version est une **clé** : `DatabaseManager.renameVersions()` renomme d'un coup `originalPaths`, `localPaths`, `segments`, `tempo`, `versionOrder`, `launchVersion` et `defaultVersion` ; tout nouveau champ indexé par version doit y être ajouté. Le fichier audio garde son nom sur disque. Ordre d'enregistrement de la modal : `planVersionEdits()` (`backend/versionOrder.js`). Changer le titre ne coupe pas la lecture ; renommer une version reconstruit la piste (elle s'arrête si elle joue). Dans le Découpage, une plage renommée est reconnue par sa position dans le fichier (`renamedSegment()`, #70)
- Version de lancement (depuis #25) : `launchVersion` optionnel, lu via `resolveLaunchVersion()` (`backend/launchVersion.js`) : la version choisie si elle existe encore, sinon la première. Choisie en cliquant le libellé de version d'une ligne de playlist, ou un bouton de version du lecteur à l'arrêt. **`defaultVersion` n'est plus lu** : il vaut « calm » par défaut même sans version calm, le réutiliser changerait silencieusement la version de démarrage des pistes existantes
- Synchronisation BPM (depuis #18) : `tempo: { version: { bpm, offsetMs } }` optionnel, réglé dans la section « Avancé » de la modal d'édition, nettoyé par `sanitizeTempo()` (`backend/tempo.js`). Si les deux versions d'un changement en ont un, la reprise vaut `Z2 = (Z1 − Y1) × (X1 / X2) + Y2` (`beatSyncedPosition()`). Sinon, même calcul avec un tempo identique et un premier temps à 0 ms (`SAME_TEMPO`, #44) : même position relative. Avant le premier temps (#60) : le premier temps n'est qu'un repère, l'écart négatif se reporte tel quel avant celui de la cible (converti au tempo de la cible), plafonné au début de la version d'arrivée (jamais d'attente silencieuse). Au-delà de la fin de la cible : **même point de sa boucle**, dans tous les modes (#50) — on retranche la durée de la cible après son premier temps (sans tempo : toute sa durée ; premier temps à 5 s sur 59 s → −54 s) autant de fois que nécessaire (1:23 → 0:24 pour 59 s). #48 avait retiré ce modulo, l'utilisateur l'a redemandé partout. Point d'entrée unique : `Track._startPositionFor()` (fondu, pause, fondu terminé avant chargement) ; pour une reprise différée, `_setResumeFor()` : si la cible n'est pas encore chargée (durée inconnue), le bouclage est refait au démarrage (`_resumeFirstBeat`, `wrapIntoLoop()`). Tap tempo (#56) : bouton « Tap » par version dans la section « Avancé » ; `createTapTempo()` (`backend/tempo.js`) ajuste une droite (moindres carrés) sur les temps des 20 derniers taps (#61 : un humain est trop imprécis sur quelques taps ; tous les taps comptent, aucun n'est ignoré), arrondi au dixième, remise à zéro après 3 s, rien hors 20–400 BPM, et remplit le champ BPM. Le premier temps n'est pas réglable au tap. Le tempo ne fait pas partie de la signature de piste : le changer ne recharge rien
- Un `Track` peut avoir plusieurs versions audio avec crossfade
- `webSecurity: false` dans BrowserWindow pour les `file://` URLs
- Dev : `make dev` ou `npm run dev` (Vite sur :3000 + electronmon)
- Lint : `make lint` / `npm run lint` (ESLint 10, `eslint.config.js` : règles recommandées, globals par environnement — navigateur pour `frontend/`, navigateur + Node pour `backend/`, CommonJS pour `electron/`). À garder à 0 problème ; un argument inutilisé volontaire se préfixe `_`
- Electron **44** (depuis #37). Le binaire n'est plus téléchargé à `npm install` mais au premier `require('electron')` (lancement de `npm run dev`) ; à la main : `npx install-electron --no`
- Node **24** LTS, fixé par `mise.toml` (et `node-version` de `.github/workflows/release.yml`, à garder alignés). Electron 44 exige Node >= 22.12. Electron 37 ne s'installait pas sous Node 26 (`extract-zip`, electron/electron#51619), corrigé depuis la mise à jour
- Dialogues natifs : depuis Electron 43, sans `defaultPath` ils s'ouvrent toujours sur Téléchargements. Toujours passer par `showOpenDialog()` de `electron/main.cjs`, qui retient le dernier dossier choisi pendant la session

---

## Performances — Optimisation Electron (prioritaire)

L'application peut mettre plusieurs dizaines de secondes à s'ouvrir sous Windows. Épuiser toutes les optimisations Electron afin de réduire ce délai.

### Optimisations à appliquer dans l'ordre

1. **`show: false` + événement `ready-to-show`** sur la BrowserWindow — ne jamais afficher une fenêtre blanche qui freeze, attendre que le renderer soit prêt
2. **Lazy loading des modules backend** — ne pas importer `AudioManager`, `DatabaseManager`, `FileManager` tous en même temps au démarrage ; charger uniquement ce qui est nécessaire au boot initial
3. **Désactiver les devtools en production** — `webContents.openDevTools()` ne doit jamais être appelé dans un build prod
4. **Build Vite optimisé** — vérifier que l'ami tourne bien sur un build prod (`npm run build`) et non en mode dev ; le mode dev est significativement plus lent
5. **Réduire les IPC au démarrage** — limiter les appels IPC synchrones dans la séquence d'init ; préférer un seul appel `init` qui retourne toutes les données nécessaires plutôt que plusieurs appels successifs
6. **`backgroundThrottling: false`** si l'app tourne en arrière-plan pendant les sessions

### Indicateur de succès
Temps d'ouverture < 3 secondes sur la machine de l'ami (Windows).

---

## UI — Direction et principes

### Contexte d'usage
L'application est utilisée dans une ambiance tamisée, en soirée, pendant une session de JDR. L'interface doit être **lisible dans le noir, sans distraire**, mais avec une identité forte qui colle à l'univers fantasy/medieval.

### Direction artistique cible
**Thème : "Grimoire sonore"** — dark, organique, légèrement médiéval-fantastique sans être kitsch. Penser parchemin noir, encre dorée, runes discrètes. Pas de néon gaming, pas de flat design générique.

- **Palette :** fonds très sombres (presque noirs, pas noirs purs), accents dorés/ambrés (`#C9A84C`, `#E8C96A`), texte crème (`#F0E6C8`)
- **Typographie :** une font display avec caractère (ex : *Cinzel*, *IM Fell English*, *Philosopher*) pour les titres/labels importants ; une font lisible pour le corps
- **Chiffres (#62)** : ceux d'IM Fell English sont elzéviriens et illisibles (« 10 » se lit « Io »). Toute pile `font-family` qui commence par IM Fell English commence par `'EB Garamond', 'IM Fell English'` : EB Garamond n'est chargée que pour les chiffres (`text=0123456789`, second `@import` de `frontend/styles.css`), les lettres restent en IM Fell English (repli glyphe par glyphe) ; `body` pose `font-feature-settings: 'lnum'` (chiffres alignés). Vérifié par `tests/digits.test.js`
- **Effets :** légères textures (grain, vignette), transitions douces, pas d'animations agressives (l'app tourne en arrière-plan pendant une session)
- **Layout :** 2 panneaux principaux (Player | Bibliothèque), navigation sobre, modals claires

### Système de thèmes (depuis #19)
8 palettes sélectionnables dans Réglages, persistées dans `settings.theme`, appliquées via `document.documentElement.dataset.theme` + variables CSS (`[data-theme="x"]` dans `frontend/styles/themes.css`) : **nuit** (défaut), **grimoire**, **taverne**, **arcane**, **forêt**, **sang**, **givre**, **parchemin** (seul thème clair — le reste suit la direction "sombre, lisible dans le noir" ci-dessus).

Toute nouvelle palette doit garantir `--bone-dim` et `--gold-2` >= 4.5:1 (WCAG AA) contre `--ink-2` (le fond le plus clair où ils apparaissent réellement — cartes/panneaux) — c'est le pire cas, passer ce seuil garantit le reste. Vérifier par calcul (pas à l'oeil) ; `tests/theme-contrast.test.js` revérifie automatiquement les 8 thèmes existants à partir de tout le CSS, à étendre si une palette est ajoutée. Penser aussi à redéfinir `--ink-dark/warm/mid/top` (vignettage) et `color-scheme` dans le nouveau bloc — oubliés une fois, ça fait hériter du vignettage de "nuit" à la place du sien.

**Tous les textes (depuis #27)** : `tests/theme-contrast.test.js` vérifie aussi *chaque* couleur de texte du CSS, composée sur son fond, à >= 4.5:1 dans les 8 thèmes, et une taille minimale de 0.7rem (glyphes décoratifs `::before`/`::after` et contrôles `:disabled` exemptés). Conséquences :
- **Jamais de couleur de texte en dur** dans une règle : passer par une variable, redéfinie par thème si besoin (`--calm-*`, `--combat-*`, `--tension-*`, `--danger-*` existent déjà, avec des variantes claires dans « parchemin »)
- **`--bone-faint` (12 % d'opacité) est réservé au décor** (bordures, séparateurs, contrôles désactivés) — jamais comme couleur de texte : ~1.3:1. Texte secondaire = `--bone-dim`
- Un texte sur fond propre (bouton, pastille) se mesure contre ce fond : l'ajouter à la liste `withOwnBackground` du test

### Système d'internationalisation (depuis #22)
Français/anglais, fichiers maison (pas de lib i18n) dans `backend/i18n.js` — un seul module partagé par le renderer (`import`) et le processus main (`import()` dynamique dans `initManagers()`, comme `DatabaseManager`/`FileManager`). Le nom de l'app change avec la langue (`app.name` : "Jukebox JDR" / "Jukebox RPG"), pas juste le contenu.

- **Clés** : `zone.sousClé` en camelCase, `t(lang, key, vars)` interpole `{placeholder}` et retombe sur le français puis sur la clé brute si absente — jamais un écran vide.
- **HTML statique** : attributs `data-i18n` / `data-i18n-placeholder` / `data-i18n-tooltip`, appliqués par `applyTranslations()` (`frontend/renderer.js`) au chargement et à chaque changement de langue. Toute nouvelle chaîne d'UI statique doit être taguée ainsi plutôt que codée en dur.
- **Texte dynamique** (toasts, statuts, messages d'erreur) : passer par le wrapper local `t(key, vars)` de `renderer.js`, jamais une chaîne française codée en dur.
- **Piège classes CSS ⇄ texte traduit** : `updateStatus()` prend une clé stable (`'playing'|'paused'|'stopped'`) et non le texte affiché — le nom de classe CSS (`.status.playing` etc. dans `frontend/styles/player.css`) ne doit **jamais** dépendre du texte traduit, sinon changer de langue casse le style. Même piège à surveiller pour toute future dérivation classe-depuis-texte.
- **Sélecteur `.theme-card`** : réutilisé à la fois par la grille de thèmes (`#theme-grid`) et la grille de langue (`#language-grid`) pour le style — toujours scoper les listeners JS (`#theme-grid .theme-card` / `#language-grid .theme-card`), jamais `.theme-card` seul, sous peine de croiser les deux (`applyTheme(undefined)` sur un clic de langue).
- **Dialogues natifs Electron** (`dialog.showOpenDialog`) : langue suivie séparément dans `electron/main.cjs` (variable `currentLanguage`, mise à jour par `settings:save`) car les handlers `dialog:openFiles`/`dialog:openFolder` n'attendent pas `managersReadyPromise` et ne peuvent pas relire `dbManager.getSettings()` à la demande.
- `tests/i18n.test.js` vérifie que les deux dictionnaires ont exactement le même jeu de clés (parité fr/en) — à garder au vert : une clé oubliée dans une langue retombe silencieusement sur l'autre plutôt que de planter, donc seul ce test l'attrape.

### Règles UI à respecter
- Modals (depuis #41) : `<dialog class="modal" aria-labelledby>` ouvertes par `openModal()` / fermées par `closeModal()` (`frontend/modal.js`), jamais par la classe `hidden` ni `body.style.overflow`. Le navigateur gère l'arrière-plan inerte, Échap et `aria-modal` ; le premier champ porte `autofocus`. **Pas de fermeture au clic sur le fond** (perte de réglages en session). Si la fermeture déclenche un rechargement qui recrée le bouton d'origine, passer `closeModal(d, { restoreFocusAfter: promesse })`. Le tooltip se déplace dans la modal ouverte (couche supérieure). Vérifié par `tests/modals.test.js`
- Modes de lecture (depuis #46) : groupe `role="radiogroup"` / `role="radio"` (`createRadioGroup()`, `frontend/roving.js`, modèle ToggleGroup shadcn/Radix + sémantique radio APG) : `aria-checked`, un seul mode atteignable par Tab, ←/→ (en boucle) et Début/Fin choisissent. Jamais la classe `active` seule : passer par `setValue()`. `rovingKeyTarget()` sert aussi aux onglets du Découpage (#45). Libellé de groupe par `data-i18n-label` (→ `aria-label`). Vérifié par `tests/roving.test.js`
- Onglets du Découpage (depuis #45) : un onglet par fichier, `role="tablist"`/`tab`/`tabpanel` (modèle Tabs shadcn/Radix), activation au focus, ←/→ Début/Fin via `rovingKeyTarget()`. Pas de bouton dans un `tab` : « Retirer ce fichier » est dans la barre d'outils. Libellés par `fileLabels()` (dossier ajouté si deux fichiers ont le même nom). Seuls les pics de waveform restent en mémoire par onglet. **Analyse des fichiers (#36)** : jamais de décodage du fichier entier pour WAV/MP3 (1 h montait à ~3 Go en MP3, ~6 Go en WAV). `audio:waveform` (`backend/audioScan.js`) : WAV PCM/float → pics calculés par le main, bloc par bloc ; MP3 → en-têtes de trames parcourus (durée exacte, retard/remplissage du tag LAME retirés comme le fait Chromium) et tranches de ~4 Mo coupées sur des frontières de trame, décodées une à une par le renderer (`decodeChunks`, `audio:readRange`) et calées sur leur fin exacte (pas de dérive) ; autres formats → décodage complet, confirmation au-delà de 30 min. Mesuré sur 1 h : renderer 446 Mo (MP3) / 147 Mo (WAV). Un fichier existant illisible garde ses segments (`keptSegments`), renvoyés tels quels par `sourceRequests()`
- Menu des playlists (depuis #40) : `currentPlaylistId` est la **seule** source de la playlist sélectionnée (plus de `<select>` caché), `playlistsCache` donne les noms. Liste accessible via `createListbox()` (`frontend/listbox.js`, modèle Select shadcn/Radix) : `aria-expanded`, `listbox`/`option`, ↑/↓/Début/Fin, recherche par lettre, Entrée/Espace, Échap/Tab. Entrée active repérée par `data-id`, jamais par nom (`markActivePlaylist()`)
- Curseurs (depuis #39) : un seul style `input[type="range"]` dans `frontend/styles/sliders.css` (vérifié par `tests/sliders.test.js`). La partie remplie suit `--fill`, tenu à jour par `initRangeFill()` (`frontend/rangeFill.js`) : saisie, `.value =` posé par le code (setter remplacé sur chaque curseur) et changement de min/max. `@property --fill` doit garder `inherits: true`, sinon la piste reste vide. La progression est un curseur (`frontend/progressSlider.js`) : un seul seek au relâchement, clavier ←/→ 5 s, PgPréc/PgSuiv 30 s, Début/Fin
- Tooltips (depuis #38) : jamais de `title` natif (bulle système grise qui ignore le thème). HTML statique : `data-tooltip` + `data-i18n-tooltip` ; JS : `setTooltip(el, texte)` (`frontend/tooltip.js`), qui pose aussi `aria-label` sur un élément sans lettre ni chiffre visible (⏮, ✕…). Un seul `#app-tooltip` piloté par délégation : 500 ms au survol, immédiat dans les 300 ms après une fermeture et au focus clavier. Logique pure (placement, minuterie) dans `frontend/tooltipPosition.js` ; `tests/tooltip.test.js` refuse tout retour de `title`
- Mouvement : durées et pulsations via les jetons de `:root` (`frontend/styles/base.css`) : `--duration-fast/base/slow` (150/200/300 ms) et `--pulse-fast/medium/slow` (1,2/2,5/3 s). Jamais de durée en dur ni de `transition: all` : nommer les propriétés que les états changent vraiment. Le garde `prefers-reduced-motion` (fin de `base.css`) rend tout quasi instantané sauf `.toast-progress`. Score transitions-agent : 55 → 84 ; ses deux remarques restantes sur les survols sont voulues (dégradé non animable, largeur de bordure)
- CSS découpé (depuis la passe « motion ») : `frontend/styles.css` ne contient que des `@import` vers `frontend/styles/*.css`, regroupés par Vite. **L'ordre des `@import` est l'ordre de la cascade.** Chaque fichier reste < 40 000 octets (limite au-delà de laquelle transitions-agent ignore un fichier en silence), vérifié par `tests/styles-split.test.js`. Les tests qui lisent le CSS passent par `readStyles()` (`tests/helpers/readStyles.js`), jamais par `readFileSync('styles.css')`
- Scrollbars (depuis #30) : un seul style global dans `frontend/styles/base.css` (`scrollbar-width: thin` + `scrollbar-color` via `--scroll-thumb`/`--scroll-thumb-hover`/`--scroll-track`), jamais masquées ; toute zone `overflow: auto` déclare `scrollbar-gutter: stable` (pas de saut de mise en page). Pas de `::-webkit-scrollbar` : ignoré par le Chromium d'Electron dès que `scrollbar-color` est défini. Vérifié par `tests/scrollbar.test.js`
- Fenêtre étroite (depuis #58) : `frontend/styles/responsive.css`, **toujours le dernier `@import`** (il resserre les règles des autres), deux paliers : ≤ 720 px (lecteur sur une colonne, lignes de bibliothèque empilées, marges réduites) et ≤ 480 px (onglets en 2×2, thèmes sur 2 colonnes, boutons compacts, ligne de Découpage sur deux rangées). `BrowserWindow` a un `minWidth: 360` / `minHeight: 480`. Toute nouvelle mise en page à colonnes fixes doit prévoir son palier ici. Vérifié par `tests/responsive.test.js` ; aucune barre de défilement horizontale à 360 et 600 px
- Barre de titre (depuis #54) : hors macOS, `titleBarStyle: 'hidden'` + `titleBarOverlay` (`electron/main.cjs`) : le système ne dessine plus que ses boutons (réduire/agrandir/fermer, disposition Windows 11 comprise) ; `#titlebar` (32 px, `frontend/styles/base.css`, `-webkit-app-region: drag`, fond `--ink-warm` = haut de l'en-tête) en occupe la place et laisse la largeur des boutons par `env(titlebar-area-width)`. `TITLEBAR_HEIGHT` (main) et la hauteur du CSS doivent rester égales. À chaque `applyTheme()`, le renderer envoie `--ink-warm` et `--bone-dim` (`syncTitleBar()` → IPC `window:setTitleBarTheme`, couleurs hexadécimales uniquement, validées côté main) : les boutons suivent le thème. Vérifié par `tests/titlebar.test.js` ; rendu des boutons à confirmer sous Windows
- Inputs avec labels clairs et taille de texte lisible (bug de l'input trop petit pour nom de version/musique)
- Popup d'ajout de musique modale propre, pas inline (`<dialog>`, voir « Modals »)
- Pas de layout qui "saute" quand une modal s'ouvre

---

## Bugs connus à corriger

Traiter dans cet ordre de priorité :

1. **Bug lecture Windows** — Une piste ne se lance qu'au deuxième clic. Probablement un timing Howler.js / IPC non résolu au premier `play()`. Investiguer `onload` vs `onplay` et s'assurer que le son est bien chargé avant `play()`.

2. **Input trop petit** — Les champs nom de version et nom de musique ont une taille inadaptée. Revoir le sizing CSS de tous les `<input>` dans les modals et formulaires inline.

3. ~~**Scrollbar visible à droite**~~ — remplacé par [#30](https://github.com/RAbdGen/JukeBox_DnD/issues/30) (fait) : scrollbars fines stylées par le thème, plus jamais masquées.

4. **Version 1 par défaut au changement de piste** — Quand on change de musique active, remettre la version index 0 comme version courante dans `AudioManager.js`, **sauf version de lancement choisie** par l'utilisateur (#25, `track.launchVersion`, voir « Stack technique »).

5. ~~**Transitions en % plutôt qu'en secondes**~~ — fait (#17), puis inversé par [#28](https://github.com/RAbdGen/JukeBox_DnD/issues/28) (fait) : la durée de fondu est désormais réglée en **secondes**.

---

## Fonctionnalités à implémenter

### Découpe de piste en versions — fait (#24, #45)
Onglet **Découpage** (à la place d'« Effets ») : un ou plusieurs fichiers, découpés à la main sur une waveform zoomable, deviennent une musique à plusieurs versions ; retouche via le bouton ✂ de la bibliothèque, présent sur toute piste (ajout d'un fichier découpé à une piste « fichiers entiers »). Design : `docs/superpowers/specs/2026-09-28-decoupage-design.md`, puis `2026-10-06-decoupage-multi-fichiers-design.md` (plusieurs fichiers). Stockage : objet `segments` indexé par version (voir « Stack technique »), pas un tableau. Le fichier source n'est jamais modifié.

### À venir (backlog, pas de spec complète)

- Fonctionnalités supplémentaires à définir au fil des sessions de dev

---

## Workflow des agents

### Synchronisation des instructions d'agents
`CLAUDE.md` et `AGENTS.md` sont deux copies strictement identiques de ces instructions. Toute modification de l'un doit être reportée dans l'autre au cours du même changement, puis leur identité doit être vérifiée.

Cette duplication reste en place tant que les agents Claude ne lisent pas nativement `AGENTS.md`. Les agents doivent lire `AGENTS.md` avant d'intervenir ; les agents Claude qui n'en disposent pas doivent également lire `CLAUDE.md`.

### Principe général
- **Tâches simples / bugs isolés / optimisations** → Claude Code travaille en autonomie, commit direct
- **Refactorings larges / nouvelles features** → itératif : plan d'abord, validation avant exécution, commits intermédiaires

### Synchronisation du repo après chaque changement
Après tout changement (bugfix, feature, correctif de review), maintenir le repo à jour, pas seulement le code :
- **Issues GitHub** — fermer/commenter les issues concernées par le changement (`gh issue close`, `gh issue comment`), en créer une nouvelle si un bug ou une piste d'amélioration est découvert en cours de route
- **Backlog CLAUDE.md** — retirer ou déplacer les items traités, ajouter les nouvelles pistes identifiées
- **Project GitHub** (backlog) — refléter les mêmes mouvements côté Project (statut/priorité des items correspondants) via `gh project item-edit`
- Ces mises à jour font partie de la tâche, pas une étape séparée à demander explicitement

### Suivi GitHub
Le [project « JukeBox_DnD Backlog »](https://github.com/users/RAbdGen/projects/2) répertorie toutes les issues ci-dessous. À chaque changement d'état, mettre à jour l'issue, le project, puis cette liste dans les deux fichiers d'instructions.

**Terminées (`Done`) :**
- [#1 — Undo suppression piste/playlist](https://github.com/RAbdGen/JukeBox_DnD/issues/1)
- [#2 — Raccourcis clavier globaux (play/pause/next/mute)](https://github.com/RAbdGen/JukeBox_DnD/issues/2)
- [#3 — Mute rapide / fade-out d'urgence](https://github.com/RAbdGen/JukeBox_DnD/issues/3)
- [#4 — Normalisation de volume entre pistes](https://github.com/RAbdGen/JukeBox_DnD/issues/4)
- [#5 — Tags/recherche dans la bibliothèque](https://github.com/RAbdGen/JukeBox_DnD/issues/5)
- [#6 — Preview audio au survol d'une piste](https://github.com/RAbdGen/JukeBox_DnD/issues/6)
- [#7 — Export/import de la bibliothèque (backup)](https://github.com/RAbdGen/JukeBox_DnD/issues/7)
- [#8 — Normalisation de volume par piste cassée par plusieurs flux](https://github.com/RAbdGen/JukeBox_DnD/issues/8)
- [#9 — Import de bibliothèque : écrase des fichiers et plante sur données malformées](https://github.com/RAbdGen/JukeBox_DnD/issues/9)
- [#10 — État désynchronisé pendant la fenêtre d'annulation (toast undo)](https://github.com/RAbdGen/JukeBox_DnD/issues/10)
- [#11 — Le timer de preview au survol survit à un re-rendu de la bibliothèque](https://github.com/RAbdGen/JukeBox_DnD/issues/11)
- [#12 — fadeVolume() ignore un ajustement manuel du slider pendant le fondu](https://github.com/RAbdGen/JukeBox_DnD/issues/12)
- [#20 — Temps de démarrage très long sur machine modeste (8Go RAM) + loading screen](https://github.com/RAbdGen/JukeBox_DnD/issues/20) — NSIS + écran de chargement, à reconfirmer sur la machine de l'ami au prochain build
- [#13 — Ajouter une piste à la playlist coupe la lecture en cours](https://github.com/RAbdGen/JukeBox_DnD/issues/13) — `AudioManager.loadPlaylist()` diff-aware, ne stoppe/recharge plus que ce qui a réellement changé
- [#14 — Impossible de réordonner ou supprimer une piste dans une playlist existante](https://github.com/RAbdGen/JukeBox_DnD/issues/14) — boutons ↑/↓/✕ par piste + `reorderPlaylistTracks()`
- [#15 — Gestion des versions d'une piste (réordonner/ajouter/supprimer) dans la modal d'édition](https://github.com/RAbdGen/JukeBox_DnD/issues/15)
- [#16 — Remplacer le preview au survol par un bouton preview](https://github.com/RAbdGen/JukeBox_DnD/issues/16) — bouton explicite ▶/⏸ par piste
- [#17 — Personnalisation : durée de fondu (crossfade) réglable](https://github.com/RAbdGen/JukeBox_DnD/issues/17) — réglage par piste dans la modal d'édition
- [#19 — Contraste de texte insuffisant (tous thèmes)](https://github.com/RAbdGen/JukeBox_DnD/issues/19) — élargi en système de 8 thèmes WCAG AA, voir section "Système de thèmes" plus haut
- [#21 — Renommer l'application « JukeBox & DnD » → « Jukebox JDR »](https://github.com/RAbdGen/JukeBox_DnD/issues/21) — au passage, dossier `userData` figé explicitement (voir section "Build et distribution")
- [#22 — Version anglaise de l'application (« Jukebox RPG »)](https://github.com/RAbdGen/JukeBox_DnD/issues/22) — i18n complète (UI + messages dynamiques + dialogues natifs), voir section "Système d'internationalisation" plus haut
- [#23 — Actions pendant un fondu / switch de musique cassent l'état de lecture (lié au mode de boucle)](https://github.com/RAbdGen/JukeBox_DnD/issues/23) — boucle appliquée à toutes les versions, fondu annulable/terminable, voir « Notes importantes »
- [#28 — Durée de fondu en secondes plutôt qu'en pourcentage](https://github.com/RAbdGen/JukeBox_DnD/issues/28) — `crossfadeDurationSeconds`, migration exacte différée (voir « Champs optionnels sur un track »)
- [#29 — Le mute reprend la durée de fondu de la piste active](https://github.com/RAbdGen/JukeBox_DnD/issues/29) — 300 ms si aucune piste active
- [#31 — Renommer le mode de lecture « Normal » → « Une fois » / « Once »](https://github.com/RAbdGen/JukeBox_DnD/issues/31)
- [#24 — Onglet « Découpage » à la place de « Effets » : découper une musique en versions](https://github.com/RAbdGen/JukeBox_DnD/issues/24) — voir « Découpe de piste en versions » plus haut
- [#32 — Les versions modifiées d'une piste de la playlist active ne sont pas rechargées](https://github.com/RAbdGen/JukeBox_DnD/issues/32) — `loadPlaylist` reconstruit une piste dont les versions/fichiers/segments ont changé
- [#27 — Contraste insuffisant des petits textes (tous thèmes)](https://github.com/RAbdGen/JukeBox_DnD/issues/27) — `--bone-faint` utilisé comme texte (~1.3:1), couleurs en dur illisibles sur « parchemin », tailles < 0.7rem ; test étendu à tous les textes
- [#25 — Choisir la version de lancement en cliquant sur une version](https://github.com/RAbdGen/JukeBox_DnD/issues/25) — `launchVersion` par piste, libellé cliquable dans la liste + boutons du lecteur à l'arrêt
- [#26 — Raccourci clavier personnalisable pour changer de version](https://github.com/RAbdGen/JukeBox_DnD/issues/26) — version suivante + versions 1 à 3, globaux, réglables dans Réglages
- [#30 — Scrollbar intégrée au thème](https://github.com/RAbdGen/JukeBox_DnD/issues/30) — style global via variables du thème, `scrollbar-gutter: stable`
- [#18 — Personnalisation : synchronisation BPM entre versions (mode avancé)](https://github.com/RAbdGen/JukeBox_DnD/issues/18) — `tempo` par version, reprise calée sur les temps, section « Avancé » de la modal d'édition
- [#33 — Découpage : l'écoute continue hors de l'onglet, et ✂ écrase une découpe non enregistrée](https://github.com/RAbdGen/JukeBox_DnD/issues/33)
- [#34 — Pistes découpées : bornes non revalidées côté base, fichier orphelin, import qui recopie le fichier partagé](https://github.com/RAbdGen/JukeBox_DnD/issues/34)
- [#35 — Lecture : petits écarts de position (fondu échoué, seek ≥ 1000 s, fin de segment au-delà du fichier)](https://github.com/RAbdGen/JukeBox_DnD/issues/35)
- [#37 — Mettre à jour Electron 37 → version supportée (≥ 40)](https://github.com/RAbdGen/JukeBox_DnD/issues/37) — Electron 44, dialogues qui retiennent le dernier dossier
- [#38 — Tooltips thémés à la place des title natifs](https://github.com/RAbdGen/JukeBox_DnD/issues/38) — modèle du Tooltip shadcn/Radix, en vanilla
- [#39 — Curseurs thémés + barre de progression manipulable](https://github.com/RAbdGen/JukeBox_DnD/issues/39) — modèle du Slider shadcn, glisser/clavier sur la progression
- [#40 — Liste des playlists accessible + source unique de la playlist sélectionnée](https://github.com/RAbdGen/JukeBox_DnD/issues/40) — corrige au passage la restauration de la dernière playlist au démarrage
- [#41 — Modals accessibles (dialog natif)](https://github.com/RAbdGen/JukeBox_DnD/issues/41) — modèle du Dialog shadcn/Radix, sans fermeture au clic sur le fond
- [#42 — Changer de version fait repartir la musique du début](https://github.com/RAbdGen/JukeBox_DnD/issues/42) — seek perdu pendant le `_playLock` HTML5 de Howler (v2.0.1)
- [#43 — Fondu à la pause et à la reprise](https://github.com/RAbdGen/JukeBox_DnD/issues/43) — durée de fondu de la piste (v2.0.1)
- [#44 — Piste découpée : changer de version repart au début du segment](https://github.com/RAbdGen/JukeBox_DnD/issues/44) — même position relative par défaut, comme un tempo identique au premier temps à 0 ms
- [#45 — Découpage : plusieurs fichiers sources découpés dans une même piste](https://github.com/RAbdGen/JukeBox_DnD/issues/45) — un onglet par fichier, ✂ sur toute piste ; spec `docs/superpowers/specs/2026-10-06-decoupage-multi-fichiers-design.md`
- [#46 — Mode de lecture « Défiler les versions »](https://github.com/RAbdGen/JukeBox_DnD/issues/46) — enchaînement en fondu avant la fin (sec depuis #51), retour à la première version ; modes en groupe radio accessible (ToggleGroup)
- [#47 — Après Stop, le bouton Lecture ne relance pas la piste](https://github.com/RAbdGen/JukeBox_DnD/issues/47) — `AudioManager.resume()` relance la piste sélectionnée (version de lancement) quand elle n'a plus de version courante
- [#48 — Changer de version au-delà de la fin : repartir du début, même en boucle unique](https://github.com/RAbdGen/JukeBox_DnD/issues/48) — `beatSyncedPosition` sans modulo (annulé par #50)
- [#36 — Mesurer la mémoire de l'onglet Découpage avec un fichier d'1 h (machine 8 Go)](https://github.com/RAbdGen/JukeBox_DnD/issues/36) — mesuré sous Linux (2,96 Go MP3 / 4,83 Go WAV), corrigé par une analyse par blocs (446 Mo / 147 Mo) ; confirmation Windows facultative (procédure dans l'issue)
- [#50 — Changer de version au-delà de la fin de la version d'arrivée : reprendre au même point de sa boucle](https://github.com/RAbdGen/JukeBox_DnD/issues/50) — modulo dans tous les modes, zone après le premier temps avec un BPM
- [#51 — Défiler les versions : passer d'une version à la suivante sans fondu](https://github.com/RAbdGen/JukeBox_DnD/issues/51) — enchaînement sec à la fin, changement manuel inchangé
- [#49 — Version découpée muette : segment ramené à zéro par une durée HTML5 sous-estimée (MP3 VBR)](https://github.com/RAbdGen/JukeBox_DnD/issues/49) — bornage `_clampSegmentToFile` (#35) retiré

- [#60 — Changement de version avant le premier temps : arriver le même nombre de temps avant celui de la cible](https://github.com/RAbdGen/JukeBox_DnD/issues/60) — plus de saut au premier temps, position plafonnée au début de la cible
- [#52 — Lag audible au changement de version (retour utilisateur)](https://github.com/RAbdGen/JukeBox_DnD/issues/52) — les autres versions se chargent pendant la lecture de la première
- [#55 — Ordre des versions réinitialisé après un découpage](https://github.com/RAbdGen/JukeBox_DnD/issues/55) — `applySourcesUpdate` garde l'ordre des versions de la piste
- [#59 — Info-bulle du bouton ✎ : « Modifier le volume » alors qu'il édite toute la piste](https://github.com/RAbdGen/JukeBox_DnD/issues/59) — « Modifier la piste » / « Edit track »
- [#57 — Bibliothèque : les boutons d'action d'une piste passent à la ligne](https://github.com/RAbdGen/JukeBox_DnD/issues/57) — `.track-actions` sans retour à la ligne, le titre se replie (`min-width: 0`)
- [#58 — Interface non responsive : rétrécissement de la fenêtre](https://github.com/RAbdGen/JukeBox_DnD/issues/58) — `responsive.css` (paliers 720/480 px) et taille minimale de fenêtre
- [#56 — Tap tempo : mesurer le BPM dans la section « Avancé »](https://github.com/RAbdGen/JukeBox_DnD/issues/56) — bouton « Tap » par version, `createTapTempo()`
- [#61 — Tap tempo : moyenne sur 20 taps par régression linéaire](https://github.com/RAbdGen/JukeBox_DnD/issues/61) — prévu pour la 2.3.1
- [#62 — Chiffres illisibles avec IM Fell English (« 10 » se lit « Io »)](https://github.com/RAbdGen/JukeBox_DnD/issues/62) — chiffres en EB Garamond (lnum), prévu pour la 2.3.1
- [#54 — Windows : barre de titre personnalisée, fondue dans l'application](https://github.com/RAbdGen/JukeBox_DnD/issues/54) — `#titlebar` + `titleBarOverlay` aux couleurs du thème
- [#53 — Découpage : pouvoir découper une version ajoutée comme fichier entier, dans la même piste](https://github.com/RAbdGen/JukeBox_DnD/issues/53) — bouton « ✂ nom » ; la version entière est conservée
- [#63 — Mise à jour automatique : proposer la nouvelle version dans l'app](https://github.com/RAbdGen/JukeBox_DnD/issues/63) — `electron-updater`, téléchargement au clic, installation jamais automatique ; première version à l'embarquer : 2.4.0
- [#64 — Fichier de version illisible : changement de version bloqué, puis silence](https://github.com/RAbdGen/JukeBox_DnD/issues/64) — `Track._handleLoadError()`, voir « Notes importantes »
- [#65 — « Ajouter une piste » ne fait rien après une ligne de version abandonnée](https://github.com/RAbdGen/JukeBox_DnD/issues/65) — sélecteur limité à `#version-inputs`
- [#66 — « # », « ? », « % », « / » dans un nom de version](https://github.com/RAbdGen/JukeBox_DnD/issues/66) — `toFileUrl()` et nom de fichier nettoyé à la copie
- [#68 — Noms de playlist et identifiants importés insérés comme du HTML](https://github.com/RAbdGen/JukeBox_DnD/issues/68) — construits via le DOM
- [#67 — Les versions nommées par un nombre (« 1 », « 2 ») ne se réordonnent pas](https://github.com/RAbdGen/JukeBox_DnD/issues/67) — champ `versionOrder`, voir « Stack technique »
- [#69 — Renommer une piste et ses versions](https://github.com/RAbdGen/JukeBox_DnD/issues/69) — modal « Modifier la piste », `renameVersions()`
- [#70 — Découpage : renommer une plage perd son BPM](https://github.com/RAbdGen/JukeBox_DnD/issues/70) — tempo et place dans l'ordre suivent la plage (`renamedSegment()`, `backend/segments.js`)

**À faire (`Todo`) :**
- (rien pour l'instant)

### Pour la prochaine release
Changements déjà sur `master` mais sans issue, à reprendre dans la description de la prochaine release (section « 🔧 Technique » ou « Qualité »), puis à vider ici une fois publiée :
- (rien pour l'instant)

### Conventions de code
- ESM partout sauf les fichiers `.cjs` d'Electron (ne pas toucher au module system sans raison)
- Pas de framework JS côté frontend (Vanilla JS, pas de React/Vue) sauf décision explicite
- Nommage : camelCase pour les variables/fonctions, PascalCase pour les classes
- Commentaires en français ou anglais (le projet mélange les deux, c'est ok)

### Ordre recommandé pour les interventions
1. Corriger les bugs listés ci-dessus
2. Optimisations performances Electron
3. Refonte UI (peut se faire en parallèle des bugfixes frontend)
4. Implémenter la feature de découpe de piste
5. Backlog features

### À ne jamais faire sans validation explicite
- Changer le schema de la DB (`data.json`) sans migration automatique
- Modifier `electron/main.cjs` en profondeur sans avoir vérifié la compatibilité IPC
- Introduire un framework JS frontend (React, Vue, Svelte) sans accord explicite
- Supprimer des fichiers audio de `userData/music/` autrement que via `FileManager.js`

---

## Build et distribution

```bash
# Dev
make dev           # Vite :3000 + electronmon

# Build Electron
npm run build      # Vite d'abord, puis electron-builder

```

**Distribution automatisée via GitHub Actions :**
- `.github/workflows/release.yml` — sur un tag `v*`, build Linux (AppImage) + Windows (installeur NSIS) sur des runners GitHub natifs (pas besoin du dual-boot), publie une GitHub Release avec les deux artefacts
- Déclenchement manuel possible (`workflow_dispatch`) pour tester le build sans créer de release
- Le dual-boot reste utile pour tester l'app en conditions réelles (surtout Windows), mais n'est plus nécessaire pour produire les installeurs
- **Windows : NSIS plutôt que portable** (depuis #20) — le mode portable d'electron-builder auto-extrait toute l'app dans un dossier temp à *chaque* lancement, identifié comme cause probable des dizaines de secondes de démarrage remontées sur une machine modeste. NSIS installe une fois (`oneClick: true`, `perMachine: false` — pas de droits admin nécessaires) puis lance directement le binaire installé. `data.json`/`music/` restent dans `app.getPath('userData')`, indépendant du mode d'installation : une désinstallation NSIS ne touche pas ce dossier par défaut (`deleteAppDataOnUninstall` volontairement non activé)
- **Dossier `userData` figé explicitement** (depuis #21) — `electron/main.cjs` appelle `app.setPath('userData', ...)` avec le nom stable `jukebox` (celui de `package.json`, jamais celui de `productName`/branding). `%APPDATA%\jukebox\` sous Windows, `~/.config/jukebox` sous Linux. But : un futur changement de nom d'affichage (comme #21 qui passe `productName` à "Jukebox JDR") ne doit jamais faire migrer silencieusement `data.json`/`music/` vers un autre dossier — ne jamais changer cette valeur sans plan de migration explicite
- **Mise à jour automatique (depuis #63)** — `electron-updater` (dépendance embarquée) lit les GitHub Releases de `RAbdGen/JukeBox_DnD` (`build.publish` provider github ; les scripts de build passent `--publish never`, la Release reste publiée par le workflow). Machine d'états pure dans `backend/updater.js` (idle → available → downloading → ready, `dismissed`, `error`) ; `electron/main.cjs` la tient (`setupUpdater()`, canaux `updater:getState/download/install/dismiss` + événement `updater:state`) et `frontend/updateNotice.js` affiche un toast persistant. Pas de vérification hors app empaquetée (`app.isPackaged`), 5 s après le chargement de la page ; `autoDownload` et `autoInstallOnAppQuit` à `false` : on propose, on télécharge au clic, on n'installe que sur « Redémarrer pour installer » (jamais en pleine session). Erreur de vérification silencieuse, erreur de téléchargement visible. La Release doit contenir `latest.yml`, `latest-linux.yml` et le `.exe.blockmap` (workflow), et les noms d'artefacts ne doivent pas contenir d'espace (`artifactName`) : GitHub les remplace par des points, le `latest*.yml` ne retrouverait plus le fichier. **Limites** : les versions <= 2.3.1 n'ont pas l'updater (première installation manuelle d'une version avec updater), installeur non signé (SmartScreen possible, electron-updater saute la vérification de signature sans certificat), jamais testé de bout en bout sous Windows

---

## Notes importantes

- `webSecurity: false` est une dette technique : la documenter et ne pas l'aggraver
- Howler.js est le seul moteur audio, ne pas le remplacer — il gère bien les sprites et le crossfade
- **Pause et reprise en fondu (depuis #43)** : `Track.pause()` fait un fondu de sortie sur la durée de fondu de la piste (comme le mute #29, non plafonnée) puis une vraie pause (`_pauseFade`) ; `resume()` relance en fondu d'entrée (`_playCurrent({ fadeIn: true })`), ou, pendant le fondu de sortie, remonte le volume sans jamais couper le son. `stopAllVersions()` annule un fondu de pause (stop, autre piste, changement de version en pause). Le lancement d'une piste n'a pas de fondu d'entrée. Toute action Howler juste après `play()` (seek, fade, pause) passe par `Track._whenStarted()` (voir « Howler — seek après play »)
- **Préchargement des versions (#52)** : `preload: false` + html5 laisse les versions non jouées « unloaded », et Howler attend `canplaythrough` au premier chargement : retard audible au premier changement de version sur une machine lente (Windows). `Track._preloadVersions()` charge les autres versions, une à la fois (un `loaderror` ne bloque pas la file), dès que la première a démarré (`play()`). Mesuré sous Linux : écart négligeable (75 ms contre 60 ms), le gain est sur disque lent ; à reconfirmer sous Windows
- **Fichier de version illisible (#64)** : Howler reste à l'état « loading » après un `loaderror` et n'émet plus rien. `Track._handleLoadError()` abandonne le fondu en attente (la version de départ continue) ou arrête la piste si c'est elle qu'on lançait, remplace le Howl par un neuf (un nouvel essai recharge) et prévient par toast (`onLoadFailed`) ; l'échec d'un simple préchargement est silencieux
- **URL et noms de fichiers (#66)** : toujours `toFileUrl()` (`backend/fileUrl.js`), jamais `file://${path}` (« # » et « ? » coupent le chemin). `copyAudioFile()` remplace les caractères interdits d'un nom de version par leur code
- **Crossfade et actions concurrentes (depuis #23)** — un fondu en cours est un état explicite de `Track` (`_crossfade` : timers + écouteur de chargement), jamais des `setTimeout` orphelins. Règles : nouveau changement de version → le fondu en cours est terminé immédiatement puis on enchaîne ; pause / seek → terminé immédiatement, l'action s'applique à la version cible ; stop / autre piste / `play()` → annulé, rien ne redémarre. Toute nouvelle action de lecture doit choisir explicitement l'un de ces trois comportements
- **Défiler les versions (#46)** : mode `cycleVersions`, porté par `Track.setVersionCycle()` (appliqué avec la boucle par `AudioManager._applyPlayMode()`). Enchaînement **sec** à la fin de la version active (#51 : le fondu anticipé mangeait la première note de la suivante) : sur `onend`, la suivante démarre à son début, à plein volume, sans fondu ; après la dernière, retour à la première ; une piste à une seule version boucle. Aucun minuteur : pause, seek, reprise n'ont rien à réarmer. La suivante se calcule depuis la version **qui vient de finir** (pendant un fondu manuel, `currentVersion` est encore la version de départ) ; finie pendant un fondu de pause, la suivante attend la reprise (à son début), sans jouer. `onTrackEnd` ne change pas de piste dans ce mode. Un changement de version **manuel** garde son fondu. Blanc d'environ 0,1 s entre deux versions (démarrage HTML5)
- **Boucle unique** : le mode `loopOne` est porté par `Track.loop` et appliqué à *toutes* les versions (`Track.setLoop()`), sinon la version atteinte par crossfade ne boucle pas et la lecture s'arrête en silence. `nextTrack()` change toujours de piste (action explicite) ; seule la fin naturelle (`onTrackEnd`) respecte la boucle unique. Seule la fin de la version *active* déclenche `onEndCallback` (pas celle de la version sortante d'un fondu)
- **Howler — seek après play** : `stop()` puis `play()` recycle le son (`reset()`, position 0) ; un `seek()` fait avant `play()` est perdu. **Et en HTML5, un seek juste après `play()` est perdu aussi (#42)** : `play()` verrouille le Howl (`_playLock`) jusqu'à la résolution de sa promesse, le seek part dans la file de Howler et n'en ressort jamais (`_loadQueue('play')` ne vide qu'une tâche « play ») — la version repartait du début. Toujours passer par `Track._seekSound(version, id, position)`, qui attend l'événement `play` du son si le verrou est posé. Getter : `howl.seek()` sans argument (un id périmé serait pris pour une position). Le faux Howl de `tests/Track.test.js` simule ce verrou : une mise en place de position dans un test passe par `setPosition()`, pas par `seek()`
- **Raccourcis globaux** (#2, #26) : fixes (touches média, `Ctrl+Alt+M`) enregistrés par `registerGlobalShortcuts()`, et raccourcis de version personnalisables (`settings.shortcuts`, défauts `Ctrl+Alt+V` / `Ctrl+Alt+1..3`, `null` = désactivé) enregistrés par `registerVersionShortcuts()` depuis les réglages. Logique pure (validation, conflits, frappe → combinaison) dans `backend/shortcuts.js` ; `FIXED_SHORTCUTS` doit rester aligné sur `registerGlobalShortcuts()` (vérifié par `tests/shortcuts.test.js`). Un raccourci global exige Ctrl/Alt/Super, sinon il volerait la touche à toutes les applis. Pendant la capture dans les Réglages, les raccourcis de version sont suspendus (`shortcuts:suspend`/`resume`), sinon le système intercepte la combinaison
- Reprise : passer par `AudioManager.resume()` / `Track.resume()`, jamais `howl.play()` direct. Après un Stop, `currentTrack` reste défini mais sans version : `AudioManager.resume()` relance alors la piste sélectionnée (#47) — sur un Howl qui joue déjà, `play()` sans id crée une seconde instance superposée
- Le fichier `améliorations.txt` est hors git intentionnellement, son contenu est désormais intégré dans ce CLAUDE.md
