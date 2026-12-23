import { Howler } from 'howler';
import { Track } from './Track.js';
import { resolveLaunchVersion } from './launchVersion.js';
import { trackSignature } from './segments.js';
import {
    normalizeCrossfadeDurationPercent,
    normalizeCrossfadeDurationSeconds,
} from './crossfadeDuration.js';

/**
 * Gestionnaire principal pour toutes les pistes audio
 * Gère le chargement, la lecture, et les transitions entre pistes
 */
export class AudioManager {
    constructor() {
        this.tracks = new Map(); // Map<trackId, Track>
        this.currentTrack = null;
        this.globalVolume = 0.5;
        this.callbacks = {
            onTrackChange: null,
            onVersionChange: null,
            onTimeUpdate: null,
            onCrossfadeDurationMigrated: null, // (trackId, seconds) : ancien réglage en % converti (#28)
            onLaunchVersionChange: null, // (trackId, version) : version de lancement choisie (#25)
            onLoadFailed: null, // (trackName, version) : version demandée illisible (#64)
        };

        // Playlist
        this.playlist = [];           // Liste ordonnée des pistes
        this.currentTrackIndex = 0;   // Index de la piste actuelle
        this.playMode = 'noLoop';     // 'noLoop', 'loopOne', 'loopAll', 'cycleVersions' (#46)
        this.currentVersion = 'calm'; // Version en cours (conservée entre pistes)

        // Configurer le volume global Howler
        Howler.volume(this.globalVolume);
    }

    /**
     * Charger une piste avec ses différentes versions
     * @param {string} trackId - Identifiant unique de la piste
     * @param {string} name - Nom d'affichage
     * @param {Object} versionPaths - Chemins des versions { calm: 'path.mp3', combat: 'path.mp3' }
     * @param {Object} [segments] - Versions découpées (#24)
     */
    loadTrack(trackId, name, versionPaths, segments = {}) {
        console.log(`📥 Chargement de la piste "${name}" (${trackId})`);

        const track = new Track(trackId, name, versionPaths, segments);
        track.loadVersions();
        // Défilement des versions (#46) : version enchaînée automatiquement
        track.onVersionCycled = () => this._onVersionCycled(track);
        track.onLoadFailed = version => this.callbacks.onLoadFailed?.(name, version);

        this.tracks.set(trackId, track);

        console.log(`✅ Piste "${name}" chargée avec ${Object.keys(versionPaths).length} versions`);
    }

    /**
     * Charger plusieurs pistes à partir d'une configuration
     * @param {Object} config - Configuration des pistes
     */
    loadTracks(config) {
        Object.keys(config).forEach(trackId => {
            const { name, versions, segments, defaultVersion, crossfadeDurationSeconds, crossfadeDurationPercent } = config[trackId];
            this.loadTrack(trackId, name, versions, segments);

            // Stocker la version par défaut
            const track = this.tracks.get(trackId);
            if (track && defaultVersion) {
                track.defaultVersion = defaultVersion;
            }
            if (track) this._applyCrossfadeConfig(track, crossfadeDurationSeconds, crossfadeDurationPercent);
        });
    }

    /**
     * Durée de fondu d'une piste : secondes (#28), sinon ancien % à migrer
     * dès que la durée du fichier sera connue.
     */
    _applyCrossfadeConfig(track, seconds, legacyPercent) {
        if (seconds !== undefined && seconds !== null) {
            track.crossfadeDurationSeconds = normalizeCrossfadeDurationSeconds(seconds);
            track.legacyCrossfadePercent = null;
        } else if (legacyPercent !== undefined && legacyPercent !== null && track.crossfadeDurationSeconds === null) {
            track.legacyCrossfadePercent = normalizeCrossfadeDurationPercent(legacyPercent);
        }
        track.onCrossfadeDurationMigrated = (migratedSeconds) => {
            if (this.callbacks.onCrossfadeDurationMigrated) {
                this.callbacks.onCrossfadeDurationMigrated(track.id, migratedSeconds);
            }
        };
    }

    /**
     * Jouer une piste spécifique
     * @param {string} trackId - ID de la piste
     * @param {string} version - Version à jouer (défaut: 'calm')
     */
    play(trackId, version = 'calm') {
        const track = this.tracks.get(trackId);

        if (!track) {
            console.error(`❌ Piste "${trackId}" introuvable`);
            return;
        }

        // Arrêter la piste actuelle si différente
        if (this.currentTrack && this.currentTrack !== track) {
            this.currentTrack.stop();
        }

        // Jouer la nouvelle piste
        this._applyPlayMode(track);
        track.play(version);
        this.currentTrack = track;
        this.currentVersion = track.currentVersion; // Rester synchronisé avec la version réellement appliquée

        // Callback
        if (this.callbacks.onTrackChange) {
            this.callbacks.onTrackChange(track.getState());
        }

        console.log(`▶️ Lecture de "${track.name}" - version "${version}"`);
    }

    /**
     * Effectuer un crossfade vers une autre version de la piste actuelle
     * @param {string} toVersion - Version cible
     * @param {number} [durationSeconds] - Durée imposée ; par défaut celle réglée sur la piste
     */
    crossfade(toVersion, durationSeconds) {
        if (!this.currentTrack) {
            console.warn('⚠️ Aucune piste en cours de lecture');
            return;
        }

        const track = this.currentTrack;
        track.crossfade(toVersion, durationSeconds, () => {
            // Fondu annulé par un changement de piste : l'état appartient déjà à la nouvelle piste
            if (track !== this.currentTrack) return;

            // Succès ou échec, rester synchronisé avec la version réellement jouée
            // (l'UI peut avoir affiché la cible par anticipation)
            this.currentVersion = track.currentVersion ?? this.currentVersion;

            if (this.callbacks.onVersionChange) {
                this.callbacks.onVersionChange(track.getState());
            }
        });
    }

    /**
     * Changer de version selon l'état de lecture (#23) :
     * - en lecture : crossfade
     * - en pause : bascule immédiate, la reprise jouera la nouvelle version
     * - à l'arrêt : mémorise simplement le choix
     * @param {string} toVersion - Version cible
     */
    switchVersion(toVersion) {
        const track = this.currentTrack;

        if (track && track.isPlaying) {
            // Un fondu déjà en cours est terminé d'abord (son callback resynchronise
            // currentVersion) : l'affichage anticipé de la cible vient donc après
            this.crossfade(toVersion);
            if (track.isCrossfading) this.currentVersion = toVersion; // resynchronisé à la fin du fondu
            return;
        }

        if (track && track.currentVersion) {
            if (track.switchVersionWhilePaused(toVersion)) {
                this.currentVersion = toVersion;
            }
            return;
        }

        // À l'arrêt : la version choisie devient la version de lancement de la
        // piste sélectionnée (#25), enregistrée par l'appelant via le callback
        const selected = this.playlist[this.currentTrackIndex];
        if (selected && this.setLaunchVersion(selected.id, toVersion) && this.callbacks.onLaunchVersionChange) {
            this.callbacks.onLaunchVersionChange(selected.id, toVersion);
        }
    }

    /**
     * Version de lancement effective d'une piste de la playlist (#25)
     * @param {string} trackId
     * @returns {string|null}
     */
    getLaunchVersion(trackId) {
        const track = this.tracks.get(trackId);
        const entry = this.playlist.find(t => t.id === trackId);
        if (!track) return null;
        return resolveLaunchVersion(track.versionNames, entry?.launchVersion);
    }

    /**
     * Choisit la version de lancement d'une piste : ne touche pas la lecture en
     * cours, seulement ses prochains lancements (#25)
     * @returns {boolean} false si la version n'existe pas sur la piste
     */
    setLaunchVersion(trackId, version) {
        const track = this.tracks.get(trackId);
        if (!track || !Object.hasOwn(track.versionPaths, version)) return false;
        this.playlist.filter(t => t.id === trackId).forEach(entry => { entry.launchVersion = version; });
        return true;
    }

    /**
     * Mettre en pause la lecture
     */
    pause() {
        if (this.currentTrack) {
            this.currentTrack.pause();
            console.log('⏸️ Pause globale');
        }
    }

    /**
     * Reprendre la lecture
     */
    resume() {
        // Après un Stop, la piste n'a plus de version courante : rien à reprendre,
        // on relance la piste sélectionnée depuis sa version de lancement (#47)
        if (this.currentTrack && !this.currentTrack.currentVersion && this.playlist.length > 0) {
            this.playTrackAtIndex(this.currentTrackIndex);
            return;
        }
        // Le volume par piste (defaultVolume) reste indépendant du volume maître Howler
        if (this.currentTrack && this.currentTrack.resume()) {
            console.log('▶️ Reprise de la lecture');
        }
    }

    /**
     * Arrêter la lecture
     */
    stop() {
        if (this.currentTrack) {
            this.currentTrack.stop();
            console.log('⏹️ Stop global');
        }
    }

    /**
     * Définir le volume global
     * @param {number} volume - Volume entre 0 et 1
     * @param {{ cancelFade?: boolean }} options - Annule le fondu actif sauf pour ses propres pas
     */
    setVolume(volume, { cancelFade = true } = {}) {
        if (cancelFade) {
            // Un réglage manuel ne doit jamais être écrasé par un fondu lancé avant lui.
            this._fadeToken = (this._fadeToken || 0) + 1;
        }

        this.globalVolume = Math.max(0, Math.min(1, volume));
        Howler.volume(this.globalVolume);

        console.log(`🔊 Volume global: ${Math.round(this.globalVolume * 100)}%`);
    }

    /**
     * Obtenir le volume global
     * @returns {number} Volume entre 0 et 1
     */
    getVolume() {
        return this.globalVolume;
    }

    /**
     * Fondu du volume global sur une courte durée (ex: mute/unmute rapide,
     * pour éviter une coupure brutale). Réutilise setVolume() à chaque pas
     * pour rester cohérent avec le volume maître Howler. Les pas internes ne
     * doivent pas annuler leur propre fondu.
     *
     * Utilise setTimeout plutôt que requestAnimationFrame : le raccourci
     * clavier global (voir electron/main.cjs) doit fonctionner même quand
     * la fenêtre n'a pas le focus / est en arrière-plan, or Chrome/Electron
     * suspend complètement rAF pour une page non visible (confirmé : avec
     * rAF, le fondu ne se déclenchait jamais une fois la fenêtre en
     * arrière-plan). setTimeout continue de s'exécuter dans ce cas.
     *
     * @param {number} targetVolume - Volume cible (0–1)
     * @param {number} duration - Durée du fondu en ms (défaut: 300)
     * @returns {Promise<void>} résout une fois le fondu terminé
     */
    fadeVolume(targetVolume, duration = 300) {
        // Un nouveau fondu invalide le précédent (ex: double appui rapide sur le raccourci)
        this._fadeToken = (this._fadeToken || 0) + 1;
        const token = this._fadeToken;

        const startVolume = this.globalVolume;
        const target = Math.max(0, Math.min(1, targetVolume));

        if (duration <= 0) {
            this.setVolume(target, { cancelFade: false });
            return Promise.resolve();
        }

        const startTime = performance.now();
        const STEP_MS = 20; // ~50 pas/s, largement suffisant pour un fondu de volume

        return new Promise((resolve) => {
            const step = () => {
                if (token !== this._fadeToken) {
                    resolve(); // un fondu plus récent a pris le relais
                    return;
                }

                const t = Math.min((performance.now() - startTime) / duration, 1);
                this.setVolume(startVolume + (target - startVolume) * t, { cancelFade: false });

                if (t < 1) {
                    setTimeout(step, STEP_MS);
                } else {
                    resolve();
                }
            };

            step();
        });
    }

    /**
     * Durée de fondu de la piste active, en ms (réutilisée par le mute, #29)
     * @param {number} fallbackMs - Si aucune piste n'est active
     * @returns {number}
     */
    getCrossfadeDurationMs(fallbackMs) {
        return this.currentTrack ? this.currentTrack.getCrossfadeDurationMs() : fallbackMs;
    }

    /**
     * Obtenir la position actuelle de lecture
     * @returns {number} Position en secondes
     */
    getCurrentTime() {
        return this.currentTrack ? this.currentTrack.getCurrentTime() : 0;
    }

    /**
     * Obtenir la durée de la piste actuelle
     * @returns {number} Durée en secondes
     */
    getDuration() {
        return this.currentTrack ? this.currentTrack.getDuration() : 0;
    }

    /**
     * Aller à une position spécifique dans la piste
     * @param {number} position - Position en secondes
     */
    seek(position) {
        if (this.currentTrack && this.currentTrack.currentVersion) {
            this.currentTrack.seek(position); // Termine un éventuel fondu en cours
            console.log(`⏩ Seek à ${position.toFixed(1)}s`);
        }
    }

    /**
     * Vérifier si une piste est en cours de lecture
     * @returns {boolean}
     */
    isPlaying() {
        return this.currentTrack ? this.currentTrack.isPlaying : false;
    }

    /**
     * Obtenir l'état complet du gestionnaire audio
     * @returns {Object}
     */
    getState() {
        return {
            currentTrack: this.currentTrack ? this.currentTrack.getState() : null,
            globalVolume: this.globalVolume,
            isPlaying: this.isPlaying(),
            availableTracks: Array.from(this.tracks.values()).map(t => ({
                id: t.id,
                name: t.name,
                versions: t.versionNames,
            })),
        };
    }

    /**
     * Enregistrer des callbacks pour les événements
     * @param {string} event - Nom de l'événement
     * @param {Function} callback - Fonction de callback
     */
    on(event, callback) {
        const key = `on${event.charAt(0).toUpperCase() + event.slice(1)}`;
        if (Object.hasOwn(this.callbacks, key)) {
            this.callbacks[key] = callback;
        }
    }

    /**
     * Obtenir toutes les pistes chargées
     * @returns {Array} Liste des pistes
     */
    getAllTracks() {
        return Array.from(this.tracks.values()).map(track => ({
            id: track.id,
            name: track.name,
            versions: track.versionNames,
            defaultVersion: track.defaultVersion || 'calm',
        }));
    }

    /**
     * Obtenir une piste spécifique
     * @param {string} trackId - ID de la piste
     * @returns {Track|null}
     */
    getTrack(trackId) {
        return this.tracks.get(trackId) || null;
    }

    // ========================================
    // GESTION DE PLAYLIST
    // ========================================

    /**
     * Charger (ou resynchroniser) une playlist complète.
     *
     * Si la piste en cours de lecture fait partie de la nouvelle config
     * (ex: ajout/retrait d'une autre piste dans la playlist active), la
     * lecture n'est pas interrompue : seules les pistes qui ont réellement
     * disparu de la config sont déchargées, les autres conservent leur
     * instance Track/Howl existante. Sinon (changement effectif de
     * playlist), le comportement reste inchangé : on stoppe tout et on
     * repart de l'index 0.
     * @param {Array} playlistConfig - Configuration de la playlist
     */
    loadPlaylist(playlistConfig) {
        console.log(`📀 Chargement de la playlist (${playlistConfig.length} pistes)`);

        // Pistes déjà chargées dont les versions, fichiers ou segments ont changé
        // (modal d'édition #15, retouche de découpe #24) : à reconstruire, sinon le
        // lecteur garde les anciens Howl (#32). Un simple réordonnancement ne compte pas.
        let rebuiltCurrentId = null;
        for (const { id, versions, segments } of playlistConfig) {
            const existing = this.tracks.get(id);
            if (existing && existing.signature !== trackSignature(versions, segments)) {
                existing.stop();
                this.tracks.delete(id);
                if (this.currentTrack === existing) {
                    this.currentTrack = null;
                    rebuiltCurrentId = id;
                }
            }
        }

        const newIds = new Set(playlistConfig.map(t => t.id));
        const currentTrackId = this.currentTrack ? this.currentTrack.id : null;
        const keepPlaying = currentTrackId !== null && newIds.has(currentTrackId);

        if (!keepPlaying && this.currentTrack) {
            this.currentTrack.stop();
            this.currentTrack = null;
        }

        // Décharger les pistes qui ne font plus partie de la playlist (la piste
        // en cours, si elle en fait encore partie, a déjà été stoppée ci-dessus)
        for (const [id, track] of this.tracks) {
            if (!newIds.has(id)) {
                if (id !== currentTrackId) track.stop();
                this.tracks.delete(id);
            }
        }

        this.playlist = [];

        playlistConfig.forEach((trackConfig) => {
            const { id, title, versions, versionOrder, segments, launchVersion, tempo, defaultVolume, crossfadeDurationSeconds, crossfadeDurationPercent } = trackConfig;

            // Ne recharger (recréer les Howl) que si la piste n'est pas déjà chargée
            if (!this.tracks.has(id)) {
                this.loadTrack(id, title, versions, segments);
            }
            this.tracks.get(id).name = title; // piste renommée (#69), sans la recharger
            this.tracks.get(id).reorderVersions(versionOrder || Object.keys(versions || {}));

            // Ajouter à la playlist
            this.playlist.push({ id, title, launchVersion });

            // Configurer le callback onEnd pour cette piste
            const track = this.tracks.get(id);
            if (track) {
                track.onEndCallback = () => this.onTrackEnd();
                // Volume par défaut de la piste (normalisation) : n'était jusqu'ici
                // jamais transmis depuis la config, donc jamais appliqué à la lecture
                if (defaultVolume !== undefined && defaultVolume !== null) {
                    track.defaultVolume = defaultVolume;
                }
                this._applyCrossfadeConfig(track, crossfadeDurationSeconds, crossfadeDurationPercent);
                track.tempo = tempo || {}; // synchronisation BPM (#18), sans reconstruire la piste
            }
        });

        const indexId = keepPlaying ? currentTrackId : rebuiltCurrentId;
        this.currentTrackIndex = indexId ? Math.max(0, this.playlist.findIndex(t => t.id === indexId)) : 0;

        if (rebuiltCurrentId) this._notifyTrackChange(); // la piste en cours a été arrêtée

        console.log(`✅ Playlist chargée : ${this.playlist.length} pistes`);
    }

    /**
     * Jouer une piste de la playlist par son index
     * @param {number} index - Index de la piste dans la playlist
     */
    playTrackAtIndex(index) {
        if (index < 0 || index >= this.playlist.length) {
            console.error(`❌ Index ${index} hors limites`);
            return;
        }

        this.currentTrackIndex = index;
        const trackConfig = this.playlist[index];
        const track = this.tracks.get(trackConfig.id);

        if (!track) {
            console.error(`❌ Piste "${trackConfig.id}" introuvable`);
            return;
        }

        // Arrêter la piste actuelle
        if (this.currentTrack && this.currentTrack !== track) {
            this.currentTrack.stop();
        }

        // Version de lancement choisie (#25), sinon la première version disponible
        const launchVersion = resolveLaunchVersion(track.versionNames, trackConfig.launchVersion);
        if (launchVersion) {
            this.currentVersion = launchVersion;
        }

        // Mode de boucle appliqué à toutes les versions, pas seulement à celle
        // lancée : sinon la version atteinte par crossfade ne boucle pas (#23)
        this._applyPlayMode(track);

        // Jouer la piste avec la première version
        track.play(this.currentVersion);
        this.currentTrack = track;

        console.log(`▶️ Lecture piste ${index + 1}/${this.playlist.length}: "${track.name}" (${this.currentVersion})`);

        this._notifyTrackChange();
    }

    _notifyTrackChange() {
        if (this.callbacks.onTrackChange) {
            this.callbacks.onTrackChange(this.getPlaylistState());
        }
    }

    /**
     * Piste suivante. Action explicite de l'utilisateur : change de piste quel
     * que soit le mode (la boucle unique ne concerne que la fin naturelle
     * d'une piste, gérée par onTrackEnd) (#23)
     */
    nextTrack() {
        console.log('⏭️ Piste suivante');

        // Passer à la piste suivante
        if (this.currentTrackIndex < this.playlist.length - 1) {
            this.playTrackAtIndex(this.currentTrackIndex + 1);
        } else {
            // Fin de playlist
            if (this.playMode === 'loopAll') {
                console.log('🔁 Fin de playlist, recommencer');
                this.playTrackAtIndex(0);
            } else {
                console.log('🏁 Fin de playlist');
                this.stop();
                this._notifyTrackChange(); // L'arrêt peut venir de la fin naturelle : l'UI doit suivre
            }
        }
    }

    /**
     * Piste précédente
     */
    previousTrack() {
        console.log('⏮️ Piste précédente');

        if (this.currentTrackIndex > 0) {
            this.playTrackAtIndex(this.currentTrackIndex - 1);
        } else {
            // Début de playlist
            if (this.playMode === 'loopAll') {
                console.log('🔁 Début de playlist, aller à la fin');
                this.playTrackAtIndex(this.playlist.length - 1);
            } else {
                console.log('ℹ️ Déjà au début de la playlist');
            }
        }
    }

    /**
     * Définir le mode de lecture
     * @param {string} mode - 'noLoop', 'loopOne', 'loopAll', 'cycleVersions'
     */
    setPlayMode(mode) {
        const validModes = ['noLoop', 'loopOne', 'loopAll', 'cycleVersions'];

        if (!validModes.includes(mode)) {
            console.error(`❌ Mode invalide: ${mode}`);
            return;
        }

        this.playMode = mode;
        console.log(`🔄 Mode de lecture: ${mode}`);

        // Mettre à jour le loop de la piste actuelle
        if (this.currentTrack) {
            this._applyPlayMode(this.currentTrack);
        }
    }

    /** Boucle unique (#23) et défilement des versions (#46) portés par la piste */
    _applyPlayMode(track) {
        track.setLoop(this.playMode === 'loopOne');
        track.setVersionCycle(this.playMode === 'cycleVersions');
    }

    _onVersionCycled(track) {
        if (track !== this.currentTrack) return;
        this.currentVersion = track.currentVersion ?? this.currentVersion;
        if (this.callbacks.onVersionChange) {
            this.callbacks.onVersionChange(track.getState());
        }
    }

    /**
     * Callback appelé automatiquement à la fin d'une piste
     */
    onTrackEnd() {
        console.log('🏁 Fin de piste détectée');

        // Le mode loopOne est géré directement par Howler (loop: true)
        // On ne fait rien ici car la piste boucle automatiquement

        // Boucle unique : la piste boucle déjà. Défilement des versions (#46) : la
        // piste enchaîne ses versions (une piste à une version boucle)
        if (this.playMode === 'loopOne' || this.playMode === 'cycleVersions') {
            return;
        }

        // Pour les autres modes, passer à la piste suivante
        this.nextTrack();
    }

    _selectedTrackState() {
        const entry = this.playlist[this.currentTrackIndex];
        const track = entry && this.tracks.get(entry.id);
        return track ? track.getState() : null;
    }

    /**
     * Obtenir l'état complet de la playlist
     * @returns {Object}
     */
    getPlaylistState() {
        return {
            playlist: this.playlist,
            currentTrackIndex: this.currentTrackIndex,
            playMode: this.playMode,
            currentVersion: this.currentVersion,
            currentTrack: this.currentTrack ? this.currentTrack.getState() : null,
            totalTracks: this.playlist.length,
            // Piste sélectionnée (même avant toute lecture) et sa version de lancement (#25)
            selectedTrack: this._selectedTrackState(),
            launchVersion: this.playlist[this.currentTrackIndex]
                ? this.getLaunchVersion(this.playlist[this.currentTrackIndex].id)
                : null,
        };
    }
}
