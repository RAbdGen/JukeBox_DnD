// Mise à jour automatique (#63) : logique pure, sans electron ni DOM.
// Le main process (electron/main.cjs) tient l'état et le branche sur electron-updater ;
// le renderer n'affiche que `describeUpdate(state)`.
//
// idle → available → downloading → ready      (parcours normal)
//                  ↘ dismissed (« Plus tard » : masqué jusqu'au prochain démarrage)
//          downloading → error (visible, car l'utilisateur a lancé le téléchargement)
// Une erreur de vérification (hors ligne, pas de Release…) laisse l'état intact : silencieuse.

export const INITIAL_STATE = { status: 'idle' };

/** Pourcentage entier borné à 0–100 ; toute valeur non numérique vaut 0 */
export function clampPercent(value) {
    const n = Number(value);
    return Number.isFinite(n) ? Math.min(100, Math.max(0, Math.round(n))) : 0;
}

/** Transition : renvoie le nouvel état, ou le même objet si l'événement n'a pas lieu d'être dans l'état courant */
export function reduceUpdate(state, event) {
    const { status } = state;
    switch (event.type) {
        case 'available': // une seule annonce par démarrage : après « Plus tard », rien ne revient
            return status === 'idle' && event.version ? { status: 'available', version: String(event.version) } : state;
        case 'download': // aussi depuis une erreur : « Réessayer »
            return status === 'available' || status === 'error'
                ? { status: 'downloading', version: state.version, percent: 0 }
                : state;
        case 'progress':
            return status === 'downloading' ? { ...state, percent: clampPercent(event.percent) } : state;
        case 'downloaded':
            return status === 'downloading' ? { status: 'ready', version: state.version } : state;
        case 'error':
            return status === 'downloading' ? { status: 'error', version: state.version } : state;
        case 'dismiss': // jamais pendant le téléchargement : rien à masquer, il se termine
            return status === 'available' || status === 'ready' || status === 'error'
                ? { status: 'dismissed', version: state.version }
                : state;
        default:
            return state;
    }
}

const DISMISS = { id: 'dismiss', labelKey: 'update.later' };

/**
 * Ce que le renderer affiche pour un état : null (rien), ou
 * { messageKey, vars, actions: [{ id, labelKey }], progress?: number }.
 * Les `id` d'action sont les noms des commandes IPC (download | install | dismiss).
 */
export function describeUpdate(state) {
    const vars = { version: state.version };
    switch (state.status) {
        case 'available':
            return { messageKey: 'update.available', vars, actions: [{ id: 'download', labelKey: 'update.download' }, DISMISS] };
        case 'downloading':
            return { messageKey: 'update.downloading', vars, actions: [], progress: state.percent };
        case 'ready':
            return { messageKey: 'update.ready', vars, actions: [{ id: 'install', labelKey: 'update.install' }, DISMISS] };
        case 'error':
            return { messageKey: 'update.error', vars, actions: [{ id: 'download', labelKey: 'update.retry' }, DISMISS] };
        default:
            return null;
    }
}
