import { Low } from 'lowdb';
import { JSONFile } from 'lowdb/node';
import path from 'path';
import { fileURLToPath } from 'url';
import {
    normalizeCrossfadeDurationPercent,
    normalizeCrossfadeDurationSeconds,
} from './crossfadeDuration.js';
import { applySourcesUpdate, carryTempo, sanitizeSegments, sourceGroups, unusedPaths, wholeVersionGroups } from './segments.js';
import { sanitizeTempo } from './tempo.js';
import { versionNames } from './versionOrder.js';

/**
 * Durée de fondu d'une piste entrante (ajout / import) : secondes (#28) si
 * présentes, sinon ancien % conservé pour migration différée (sa conversion
 * exige la durée du fichier, inconnue ici), sinon valeur par défaut en secondes.
 */
function normalizeIncomingCrossfade(track) {
    const { crossfadeDurationPercent, ...rest } = track;
    if (track.crossfadeDurationSeconds !== undefined && track.crossfadeDurationSeconds !== null) {
        return { ...rest, crossfadeDurationSeconds: normalizeCrossfadeDurationSeconds(track.crossfadeDurationSeconds) };
    }
    if (crossfadeDurationPercent !== undefined && crossfadeDurationPercent !== null) {
        return { ...rest, crossfadeDurationPercent: normalizeCrossfadeDurationPercent(crossfadeDurationPercent) };
    }
    return { ...rest, crossfadeDurationSeconds: normalizeCrossfadeDurationSeconds(undefined) };
}

/** Tempo nettoyé (#18) pour les versions de la piste ; retiré s'il n'en reste rien */
function setTempo(track, tempo) {
    const clean = sanitizeTempo(tempo, Object.keys(track.localPaths || track.originalPaths || {}));
    if (clean) {
        track.tempo = clean;
    } else {
        delete track.tempo;
    }
}

/**
 * Piste entrante (ajout / import) : durée de fondu normalisée (#28) et
 * segments nettoyés (#24) — un segment invalide est retiré, la version
 * redevient « fichier entier ».
 */
function normalizeIncomingTrack(track) {
    const normalized = normalizeIncomingCrossfade(track);
    const segments = sanitizeSegments(normalized.segments, normalized.localPaths);
    if (segments) {
        normalized.segments = segments;
    } else {
        delete normalized.segments;
    }
    setTempo(normalized, normalized.tempo);
    return normalized;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Gestionnaire de base de données avec lowdb
 * NOUVELLE ARCHITECTURE v2.0 : library + playlists séparées
 */
export class DatabaseManager {
    constructor(userDataPath = null) {
        this.db = null;
        this.dbPath = userDataPath
            ? path.join(userDataPath, 'data.json')
            : path.join(__dirname, '..', 'data.json');
    }

    async init() {
        try {
            console.log(`📀 Initialisation de la DB: ${this.dbPath}`);

            const adapter = new JSONFile(this.dbPath);
            this.db = new Low(adapter, this.getDefaultData());

            await this.db.read();

            if (!this.db.data || Object.keys(this.db.data).length === 0) {
                this.db.data = this.getDefaultData();
                await this.db.write();
                console.log('✅ DB initialisée (v2.0)');
            } else {
                // Migration de v1 à v2 si nécessaire
                if (!this.db.data.library) {
                    await this.migrateToV2();
                }
                console.log('✅ DB chargée avec succès');
            }
        } catch (error) {
            console.error('❌ Erreur initialisation DB:', error);
            throw error;
        }
    }

    getDefaultData() {
        return {
            library: [],      // Bibliothèque de toutes les pistes
            playlists: [      // Playlists avec IDs de tracks
                {
                    id: 'default',
                    name: 'Ma Playlist D&D',
                    trackIds: [],
                    createdAt: new Date().toISOString()
                }
            ],
            settings: {
                volume: 0.5,
                playMode: 'noLoop',
                lastPlaylistId: 'default',
                lastTrackIndex: 0,
                lastVersion: 'calm'
            },
            metadata: {
                version: '2.0',
                lastModified: new Date().toISOString()
            }
        };
    }

    /**
     * Migration de la structure v1 (tracks dans playlists) vers v2 (library séparée)
     */
    async migrateToV2() {
        console.log('🔄 Migration vers v2.0...');

        const library = [];
        const newPlaylists = [];

        // Convertir les anciennes playlists
        for (const oldPlaylist of this.db.data.playlists || []) {
            const trackIds = [];

            // Extraire les tracks et les mettre dans library
            for (const track of oldPlaylist.tracks || []) {
                library.push(track);
                trackIds.push(track.id);
            }

            newPlaylists.push({
                id: oldPlaylist.id,
                name: oldPlaylist.name,
                trackIds: trackIds,
                createdAt: new Date().toISOString()
            });
        }

        this.db.data.library = library;
        this.db.data.playlists = newPlaylists;
        this.db.data.metadata.version = '2.0';

        await this.db.write();
        console.log(`✅ Migration terminée: ${library.length} pistes en bibliothèque`);
    }

    updateMetadata() {
        if (this.db.data.metadata) {
            this.db.data.metadata.lastModified = new Date().toISOString();
        }
    }

    // ============================================
    // GESTION DE LA BIBLIOTHÈQUE
    // ============================================

    async getLibrary() {
        return this.db.data.library || [];
    }

    async getTrack(trackId) {
        return this.db.data.library.find(t => t.id === trackId);
    }

    async addTrackToLibrary(track) {
        // Ajouter metadata si manquante
        if (!track.metadata) {
            track.metadata = {
                addedAt: new Date().toISOString(),
                modifiedAt: new Date().toISOString()
            };
        }

        track = normalizeIncomingTrack(track);
        this.db.data.library.push(track);

        this.updateMetadata();
        await this.db.write();

        console.log(`➕ Piste "${track.title}" ajoutée à la bibliothèque`);

        return track;
    }

    async updateTrack(trackId, updates) {
        const track = this.db.data.library.find(t => t.id === trackId);

        if (!track) {
            throw new Error(`Track ${trackId} introuvable`);
        }

        // Appliquer les mises à jour
        const normalizedUpdates = { ...updates };
        if (Object.hasOwn(normalizedUpdates, 'crossfadeDurationPercent')) {
            normalizedUpdates.crossfadeDurationPercent = normalizeCrossfadeDurationPercent(
                normalizedUpdates.crossfadeDurationPercent
            );
        }
        if (Object.hasOwn(normalizedUpdates, 'crossfadeDurationSeconds')) {
            normalizedUpdates.crossfadeDurationSeconds = normalizeCrossfadeDurationSeconds(
                normalizedUpdates.crossfadeDurationSeconds
            );
            delete track.crossfadeDurationPercent; // Ancien format migré (#28)
        }
        // Version de lancement (#25) : uniquement une version existante
        if (Object.hasOwn(normalizedUpdates, 'launchVersion')
            && !Object.hasOwn(track.localPaths || track.originalPaths || {}, normalizedUpdates.launchVersion)) {
            delete normalizedUpdates.launchVersion;
            delete track.launchVersion;
        }
        const hasTempo = Object.hasOwn(normalizedUpdates, 'tempo');
        const tempo = normalizedUpdates.tempo;
        delete normalizedUpdates.tempo;
        Object.assign(track, normalizedUpdates);
        if (hasTempo) setTempo(track, tempo); // synchronisation BPM (#18)

        // Mettre à jour les métadonnées
        if (track.metadata) {
            track.metadata.modifiedAt = new Date().toISOString();
        }

        this.updateMetadata();
        await this.db.write();

        console.log(`✏️ Piste "${track.title}" mise à jour`);

        return track;
    }

    async deleteTrack(trackId) {
        // Supprimer de la bibliothèque
        const initialLength = this.db.data.library.length;
        this.db.data.library = this.db.data.library.filter(t => t.id !== trackId);

        // Supprimer des playlists
        for (const playlist of this.db.data.playlists) {
            playlist.trackIds = playlist.trackIds.filter(id => id !== trackId);
        }

        if (this.db.data.library.length < initialLength) {
            this.updateMetadata();
            await this.db.write();
            console.log(`🗑️ Piste ${trackId} supprimée de la bibliothèque et des playlists`);
            return true;
        }

        return false;
    }

    async addVersionToTrack(trackId, versionName, originalPath, localPath) {
        const track = this.db.data.library.find(t => t.id === trackId);

        if (!track) {
            throw new Error(`Track ${trackId} introuvable`);
        }

        // Ajouter la version
        if (!track.originalPaths) track.originalPaths = {};
        if (!track.localPaths) track.localPaths = {};

        track.originalPaths[versionName] = originalPath;
        track.localPaths[versionName] = localPath;

        // Un vrai fichier remplace une version découpée du même nom (modal #15) :
        // son segment ne doit plus s'appliquer au nouveau fichier (#24)
        if (track.segments) {
            delete track.segments[versionName];
            if (Object.keys(track.segments).length === 0) delete track.segments;
        }

        // Mettre à jour metadata
        if (track.metadata) {
            track.metadata.modifiedAt = new Date().toISOString();
        }

        this.updateMetadata();
        await this.db.write();

        console.log(`➕ Version "${versionName}" ajoutée à "${track.title}"`);

        return track;
    }

    /**
     * Retirer une version d'une piste (métadonnées DB uniquement — le
     * fichier audio local est supprimé côté appelant via FileManager).
     * Refuse de retirer la dernière version restante : une piste doit
     * toujours avoir au moins une version jouable.
     * @param {string} trackId
     * @param {string} versionName
     * @returns {Promise<boolean>}
     */
    async removeVersionFromTrack(trackId, versionName) {
        const track = this.db.data.library.find(t => t.id === trackId);

        if (!track) {
            throw new Error(`Track ${trackId} introuvable`);
        }

        const names = Object.keys(track.localPaths || track.originalPaths || {});

        if (!names.includes(versionName)) {
            return false;
        }

        if (names.length <= 1) {
            throw new Error('Impossible de retirer la dernière version d\'une piste');
        }

        if (track.originalPaths) delete track.originalPaths[versionName];
        if (track.localPaths) delete track.localPaths[versionName];
        if (track.segments) {
            delete track.segments[versionName];
            if (Object.keys(track.segments).length === 0) delete track.segments;
        }
        if (track.launchVersion === versionName) delete track.launchVersion; // #25 : retour à la 1re version
        if (track.tempo) setTempo(track, track.tempo); // #18 : tempo de la version retirée

        if (track.defaultVersion === versionName) {
            track.defaultVersion = versionNames(track)[0];
        }

        if (track.metadata) {
            track.metadata.modifiedAt = new Date().toISOString();
        }

        this.updateMetadata();
        await this.db.write();

        console.log(`🗑️ Version "${versionName}" retirée de "${track.title}"`);
        return true;
    }

    /**
     * Renommer des versions (#69) : tout ce qui est indexé par leur nom suit.
     * Les fichiers audio gardent le leur. Appliqué d'un coup (un échange
     * calm ↔ combat est permis), rien n'est modifié en cas d'erreur.
     * @param {string} trackId
     * @param {Object<string, string>} renames - { ancien nom: nouveau nom }
     * @returns {Promise<Object>} la piste
     */
    async renameVersions(trackId, renames) {
        const track = this.db.data.library.find(t => t.id === trackId);
        if (!track) throw new Error(`Track ${trackId} introuvable`);

        const names = versionNames(track);
        const targets = new Map(Object.entries(renames || {}).map(([from, to]) => [from, String(to ?? '').trim()]));
        for (const [from, to] of targets) {
            if (!names.includes(from)) throw new Error(`Version "${from}" introuvable`);
            if (!to) throw new Error('Nom de version vide');
        }
        const rename = name => targets.get(name) ?? name;
        const order = names.map(rename);
        if (new Set(order.map(name => name.toLowerCase())).size !== order.length) {
            throw new Error('Nom de version déjà utilisé');
        }

        for (const field of ['originalPaths', 'localPaths', 'segments', 'tempo']) {
            if (!track[field]) continue;
            track[field] = Object.fromEntries(Object.entries(track[field]).map(([name, value]) => [rename(name), value]));
        }
        for (const field of ['launchVersion', 'defaultVersion']) {
            if (track[field]) track[field] = rename(track[field]);
        }
        track.versionOrder = order;

        if (track.metadata) track.metadata.modifiedAt = new Date().toISOString();
        this.updateMetadata();
        await this.db.write();

        console.log(`✏️ Versions de "${track.title}" renommées`);
        return track;
    }

    /**
     * Réordonner les versions d'une piste.
     * @param {string} trackId
     * @param {string[]} orderedVersionNames - Doit contenir exactement les
     *   mêmes noms de version que ceux actuellement présents (permutation).
     * @returns {Promise<boolean>}
     */
    async reorderTrackVersions(trackId, orderedVersionNames) {
        const track = this.db.data.library.find(t => t.id === trackId);

        if (!track) {
            return false;
        }

        const current = Object.keys(track.localPaths || track.originalPaths || {}).sort();
        const incoming = [...(orderedVersionNames || [])].sort();
        const isSamePermutation = current.length === incoming.length
            && current.every((name, i) => name === incoming[i]);

        if (!isSamePermutation) {
            console.error(`❌ reorderTrackVersions: orderedVersionNames n'est pas une permutation valide pour ${trackId}`);
            return false;
        }

        const reorder = (obj) => {
            if (!obj) return obj;
            const result = {};
            for (const name of orderedVersionNames) result[name] = obj[name];
            return result;
        };

        track.originalPaths = reorder(track.originalPaths);
        track.localPaths = reorder(track.localPaths);
        track.versionOrder = [...orderedVersionNames]; // seul ordre fiable pour des noms comme « 1 » (#67)

        this.updateMetadata();
        await this.db.write();

        console.log(`🔀 Versions de "${track.title}" réordonnées`);
        return true;
    }

    /**
     * Retouche des versions découpées d'une piste (#45) : `sources` remplace
     * toutes ses sources. Un `localPath` doit être celui d'une source de la
     * piste, ou un fichier tout juste copié (`newLocalPaths`). Tout est validé
     * avant la moindre modification (#34).
     * @returns {{ result: object, unusedPaths: string[] }} piste enregistrée, fichiers qui ne servent plus
     */
    async updateSources(trackId, sources, { launchVersion, newLocalPaths = [] } = {}) {
        const index = this.db.data.library.findIndex(t => t.id === trackId);
        if (index === -1) throw new Error(`Track ${trackId} introuvable`);
        const track = this.db.data.library[index];
        if (!Array.isArray(sources)) throw new Error(`Sources invalides pour ${trackId}`);

        const existing = new Map(sourceGroups(track).map(group => [group.localPath, group.originalPath]));
        // Le fichier d'une version entière peut aussi être découpé (#53) ; la version reste entière
        for (const { localPath, originalPath } of wholeVersionGroups(track)) {
            if (!existing.has(localPath)) existing.set(localPath, originalPath);
        }
        const clean = sources.map(source => {
            const isNew = newLocalPaths.includes(source?.localPath);
            if (!isNew && !existing.has(source?.localPath)) throw new Error(`Fichier inconnu pour ${trackId}`);
            const names = Object.keys(source.segments || {});
            const segments = sanitizeSegments(source.segments, Object.fromEntries(names.map(name => [name, true])));
            if (!segments || Object.keys(segments).length !== names.length) {
                throw new Error(`Segments invalides pour ${trackId}`);
            }
            const originalPath = isNew ? (source.originalPath ?? source.localPath) : existing.get(source.localPath);
            return { localPath: source.localPath, originalPath, segments };
        });

        const next = applySourcesUpdate(structuredClone(track), clean);
        if (launchVersion && Object.hasOwn(next.localPaths, launchVersion)) {
            next.launchVersion = launchVersion;
        } else if (next.launchVersion && !Object.hasOwn(next.localPaths, next.launchVersion)) {
            delete next.launchVersion; // version de lancement retirée (#25)
        }
        if (next.tempo) setTempo(next, carryTempo(track, next)); // versions renommées (#70) ou retirées (#18)
        if (next.metadata) next.metadata.modifiedAt = new Date().toISOString();

        this.db.data.library[index] = next;
        this.updateMetadata();
        await this.db.write();

        console.log(`✂️ Découpe de "${next.title}" mise à jour`);
        return { result: next, unusedPaths: unusedPaths(track.localPaths, next.localPaths) };
    }

    // ============================================
    // GESTION DES PLAYLISTS
    // ============================================

    async getPlaylists() {
        return this.db.data.playlists || [];
    }

    async getPlaylist(id) {
        return this.db.data.playlists.find(p => p.id === id);
    }

    async getPlaylistWithTracks(playlistId) {

        const playlist = this.db.data.playlists.find(p => p.id === playlistId);

        if (!playlist) {
            return null;
        }

        // Résoudre les IDs en tracks complètes
        const tracks = playlist.trackIds
            .map(id => this.db.data.library.find(t => t.id === id))
            .filter(t => t !== undefined);

        return {
            ...playlist,
            tracks
        };
    }

    async savePlaylist(playlist) {
        const index = this.db.data.playlists.findIndex(p => p.id === playlist.id);

        // Assurer que trackIds existe
        if (!playlist.trackIds) {
            playlist.trackIds = [];
        }

        // Ajouter createdAt si nouveau
        if (index < 0 && !playlist.createdAt) {
            playlist.createdAt = new Date().toISOString();
        }

        if (index >= 0) {
            this.db.data.playlists[index] = playlist;
            console.log(`✏️ Playlist "${playlist.name}" mise à jour`);
        } else {
            this.db.data.playlists.push(playlist);
            console.log(`➕ Playlist "${playlist.name}" créée`);
        }

        this.updateMetadata();
        await this.db.write();

        return playlist;
    }

    async deletePlaylist(id) {
        const initialLength = this.db.data.playlists.length;
        this.db.data.playlists = this.db.data.playlists.filter(p => p.id !== id);

        // Mise à jour inPlaylists des tracks
        for (const track of this.db.data.library) {
            if (track.inPlaylists) {
                track.inPlaylists = track.inPlaylists.filter(pId => pId !== id);
            }
        }

        if (this.db.data.playlists.length < initialLength) {
            this.updateMetadata();
            await this.db.write();
            console.log(`🗑️ Playlist ${id} supprimée`);
            return true;
        }

        return false;
    }

    async addTrackIdToPlaylist(playlistId, trackId) {
        const playlist = this.db.data.playlists.find(p => p.id === playlistId);
        const track = this.db.data.library.find(t => t.id === trackId);

        if (!playlist) {
            throw new Error(`Playlist ${playlistId} introuvable`);
        }

        if (!track) {
            throw new Error(`Track ${trackId} introuvable`);
        }

        // Ajouter l'ID si pas déjà présent
        if (!playlist.trackIds.includes(trackId)) {
            playlist.trackIds.push(trackId);

            // Mettre à jour inPlaylists du track
            if (!track.inPlaylists) {
                track.inPlaylists = [];
            }
            if (!track.inPlaylists.includes(playlistId)) {
                track.inPlaylists.push(playlistId);
            }

            this.updateMetadata();
            await this.db.write();

            console.log(`➕ Track ${trackId} ajouté à playlist ${playlistId}`);
            return true;
        }

        return false;
    }

    async removeTrackIdFromPlaylist(playlistId, trackId) {
        const playlist = this.db.data.playlists.find(p => p.id === playlistId);
        const track = this.db.data.library.find(t => t.id === trackId);

        if (!playlist) {
            throw new Error(`Playlist ${playlistId} introuvable`);
        }

        const initialLength = playlist.trackIds.length;
        playlist.trackIds = playlist.trackIds.filter(id => id !== trackId);

        // Mettre à jour inPlaylists du track
        if (track && track.inPlaylists) {
            track.inPlaylists = track.inPlaylists.filter(pId => pId !== playlistId);
        }

        if (playlist.trackIds.length < initialLength) {
            this.updateMetadata();
            await this.db.write();
            console.log(`🗑️ Track ${trackId} retiré de playlist ${playlistId}`);
            return true;
        }

        return false;
    }

    /**
     * Réordonner les pistes d'une playlist.
     * @param {string} playlistId
     * @param {string[]} orderedTrackIds - Doit contenir exactement les mêmes IDs
     *   que `playlist.trackIds` (même ensemble, même longueur), dans le nouvel ordre.
     * @returns {Promise<boolean>} false si la playlist est introuvable ou si
     *   orderedTrackIds n'est pas une permutation valide de trackIds actuel
     */
    async reorderPlaylistTracks(playlistId, orderedTrackIds) {
        const playlist = this.db.data.playlists.find(p => p.id === playlistId);

        if (!playlist) {
            return false;
        }

        const current = [...playlist.trackIds].sort();
        const incoming = [...(orderedTrackIds || [])].sort();
        const isSamePermutation = current.length === incoming.length
            && current.every((id, i) => id === incoming[i]);

        if (!isSamePermutation) {
            console.error(`❌ reorderPlaylistTracks: orderedTrackIds n'est pas une permutation valide pour playlist ${playlistId}`);
            return false;
        }

        playlist.trackIds = [...orderedTrackIds];

        this.updateMetadata();
        await this.db.write();

        console.log(`🔀 Playlist ${playlistId} réordonnée`);
        return true;
    }

    // ============================================
    // SETTINGS
    // ============================================

    async saveSettings(settings) {
        this.db.data.settings = {
            ...this.db.data.settings,
            ...settings
        };

        this.updateMetadata();
        await this.db.write();

        console.log('💾 Settings sauvegardés');

        return this.db.data.settings;
    }

    async getSettings() {
        return this.db.data.settings || this.getDefaultData().settings;
    }

    // ============================================
    // UTILITAIRES
    // ============================================

    async exportData() {
        return JSON.stringify(this.db.data, null, 2);
    }

    async importData(jsonData) {
        try {
            const data = JSON.parse(jsonData);
            this.db.data = data;
            await this.db.write();
            console.log('✅ Données importées');
            return true;
        } catch (error) {
            console.error('❌ Erreur import:', error);
            return false;
        }
    }

    async reset() {
        this.db.data = this.getDefaultData();
        await this.db.write();
        console.log('🔄 DB réinitialisée');
    }

    // ============================================
    // EXPORT / IMPORT (backup portable — voir FileManager pour la copie
    // des fichiers audio ; distinct de exportData()/importData() ci-dessus
    // qui dump/remplacent toute la DB avec des chemins absolus non
    // portables entre machines)
    // ============================================

    /**
     * Fusionne une bibliothèque importée dans la DB locale : les pistes
     * et playlists déjà présentes (même id) sont ignorées, les nouvelles
     * sont ajoutées. Ne remplace jamais rien.
     * @param {Object} imported - { library, playlists } avec des nouvelles
     *   pistes dont localPaths a été réécrit vers des chemins absolus locaux
     * @returns {Promise<{tracksAdded: number, tracksSkipped: number, playlistsAdded: number, playlistsMerged: number}>}
     */
    async mergeImportedLibrary(imported) {
        const stats = { tracksAdded: 0, tracksSkipped: 0, playlistsAdded: 0, playlistsMerged: 0 };
        const existingTrackIds = new Set(this.db.data.library.map(t => t.id));

        for (const track of imported.library || []) {
            if (existingTrackIds.has(track.id)) {
                stats.tracksSkipped++;
                continue;
            }
            this.db.data.library.push(normalizeIncomingTrack(track));
            existingTrackIds.add(track.id);
            stats.tracksAdded++;
        }

        for (const playlist of imported.playlists || []) {
            const importedTrackIds = Array.isArray(playlist.trackIds) ? playlist.trackIds : [];
            const existing = this.db.data.playlists.find(p => p.id === playlist.id);
            if (existing) {
                const existingTrackIds = Array.isArray(existing.trackIds) ? existing.trackIds : [];
                const merged = new Set([...existingTrackIds, ...importedTrackIds]);
                existing.trackIds = Array.from(merged);
                stats.playlistsMerged++;
            } else {
                this.db.data.playlists.push({ ...playlist, trackIds: importedTrackIds });
                stats.playlistsAdded++;
            }
        }

        this.updateMetadata();
        await this.db.write();

        console.log(`✅ Import fusionné : ${stats.tracksAdded} piste(s) ajoutée(s), ${stats.tracksSkipped} déjà présente(s)`);

        return stats;
    }
}
