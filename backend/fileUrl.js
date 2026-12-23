/**
 * Chemin local → URL file://. « # » et « ? » y couperaient le nom du fichier,
 * « % » y serait décodé (#66). Une URL est renvoyée telle quelle.
 */
export function toFileUrl(path) {
    if (!path || path.startsWith('http') || path.startsWith('file://')) return path;
    return `file://${path.replace(/[%#?]/g, encodeURIComponent)}`;
}
