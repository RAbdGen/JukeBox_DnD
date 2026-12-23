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

/** Versions d'une piste de la bibliothèque, dans leur ordre */
export function versionNames(track) {
    return orderedNames(track?.localPaths || track?.originalPaths, track?.versionOrder);
}
