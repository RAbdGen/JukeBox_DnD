/**
 * Versions dans l'ordre choisi (#67). L'ordre des clés d'un objet ne suffit pas :
 * JavaScript place toujours les clés entières (« 1 », « 2 ») en premier. D'où
 * `track.versionOrder` (optionnel) ; une version qu'il ne cite pas vient en fin,
 * un nom qui n'existe plus est ignoré.
 * @param {Object} versions - { nom: chemin }
 * @param {string[]} [versionOrder]
 * @returns {string[]}
 */
export function orderedNames(versions, versionOrder) {
    const names = Object.keys(versions || {});
    const chosen = Array.isArray(versionOrder) ? versionOrder.filter(name => names.includes(name)) : [];
    return [...new Set([...chosen, ...names])];
}

/**
 * Étapes d'enregistrement des versions de la modal d'édition (#69), à jouer dans
 * l'ordre removeFirst → renames → ajouts → removeLast. Une version retirée l'est
 * en dernier (l'ajout peut échouer, et la dernière version ne peut pas partir),
 * sauf si un renommage reprend son nom.
 * @param {string[]} originalNames - versions enregistrées
 * @param {{ name: string, originalName?: string }[]} versions - sans originalName : version ajoutée
 */
export function planVersionEdits(originalNames, versions) {
    const kept = versions.filter(v => v.originalName !== undefined);
    const renamed = kept.filter(v => v.name !== v.originalName);
    const targets = new Set(renamed.map(v => v.name.toLowerCase()));
    const stillUsed = new Set([
        ...kept.map(v => v.originalName),
        ...versions.filter(v => v.originalName === undefined).map(v => v.name), // même nom : fichier remplacé
    ]);
    const removed = originalNames.filter(name => !stillUsed.has(name));
    return {
        removeFirst: removed.filter(name => targets.has(name.toLowerCase())),
        renames: Object.fromEntries(renamed.map(v => [v.originalName, v.name])),
        removeLast: removed.filter(name => !targets.has(name.toLowerCase())),
    };
}

/** Versions d'une piste de la bibliothèque, dans leur ordre */
export function versionNames(track) {
    return orderedNames(track?.localPaths || track?.originalPaths, track?.versionOrder);
}
