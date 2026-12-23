const { contextBridge, ipcRenderer } = require('electron');

/**
 * Expose des APIs sécurisées au renderer process
 * Architecture v2.0 avec bibliothèque musicale complète
 */
contextBridge.exposeInMainWorld('electronAPI', {
    // ========================================
    // DIALOGUES
    // ========================================

    setTitleBarTheme: (colors) => ipcRenderer.invoke('window:setTitleBarTheme', colors),
    openFiles: () => ipcRenderer.invoke('dialog:openFiles'),
    openFolder: () => ipcRenderer.invoke('dialog:openFolder'),
    scanFolder: (folderPath) => ipcRenderer.invoke('dialog:scanFolder', folderPath),

    // ========================================
    // LIBRARY (Bibliothèque)
    // ========================================

    /**
     * Ajouter une piste à la bibliothèque
     * @param {Object} trackData - {title, versions: {calm: path, combat: path}, defaultVersion, defaultVolume}
     * @param {Array<string>} selectedPlaylists - IDs des playlists
     */
    addTrack: (trackData, selectedPlaylists) =>
        ipcRenderer.invoke('library:addTrack', trackData, selectedPlaylists),

    getLibrary: () => ipcRenderer.invoke('library:getLibrary'),
    getTrack: (trackId) => ipcRenderer.invoke('library:getTrack', trackId),
    updateTrack: (trackId, updates) => ipcRenderer.invoke('library:updateTrack', trackId, updates),
    deleteTrack: (trackId) => ipcRenderer.invoke('library:deleteTrack', trackId),
    addVersion: (trackId, versionName, filePath) =>
        ipcRenderer.invoke('library:addVersion', trackId, versionName, filePath),
    removeVersion: (trackId, versionName) =>
        ipcRenderer.invoke('library:removeVersion', trackId, versionName),
    renameVersions: (trackId, renames) =>
        ipcRenderer.invoke('library:renameVersions', trackId, renames),
    reorderVersions: (trackId, orderedVersionNames) =>
        ipcRenderer.invoke('library:reorderVersions', trackId, orderedVersionNames),

    /**
     * Onglet Découpage (#24) : lecture brute d'un fichier audio (waveform),
     * ajout d'une musique découpée (un ou plusieurs fichiers, #45), retouche
     * de ses fichiers découpés.
     */
    readAudioFile: (filePath) => ipcRenderer.invoke('audio:readFile', filePath),
    // Longs fichiers (#36) : pics (WAV) ou tranches (MP3), sans transférer le fichier entier
    analyzeAudio: (filePath) => ipcRenderer.invoke('audio:waveform', filePath),
    readAudioRange: (filePath, offset, length) => ipcRenderer.invoke('audio:readRange', filePath, offset, length),
    addSegmentedTrack: (trackData, selectedPlaylists) =>
        ipcRenderer.invoke('library:addSegmentedTrack', trackData, selectedPlaylists),
    updateSources: (trackId, requests, launchVersion) =>
        ipcRenderer.invoke('library:updateSources', trackId, requests, launchVersion),

    /**
     * Exporter la bibliothèque (JSON + copie des fichiers audio) vers un
     * dossier choisi par l'utilisateur. Résout null si annulé.
     */
    exportLibrary: () => ipcRenderer.invoke('library:exportLibrary'),

    /**
     * Importer une bibliothèque exportée (fusion, ne remplace rien).
     * Résout null si annulé.
     */
    importLibrary: () => ipcRenderer.invoke('library:importLibrary'),

    // ========================================
    // PLAYLISTS
    // ========================================

    getAllPlaylists: () => ipcRenderer.invoke('playlist:getAll'),
    getPlaylist: (id) => ipcRenderer.invoke('playlist:get', id),
    getPlaylistWithTracks: (id) => ipcRenderer.invoke('playlist:getWithTracks', id),
    savePlaylist: (playlist) => ipcRenderer.invoke('playlist:save', playlist),
    createPlaylist: (name) => ipcRenderer.invoke('playlist:create', name),
    deletePlaylist: (id) => ipcRenderer.invoke('playlist:delete', id),
    addTrackToPlaylist: (playlistId, trackId) =>
        ipcRenderer.invoke('playlist:addTrack', playlistId, trackId),
    removeTrackFromPlaylist: (playlistId, trackId) =>
        ipcRenderer.invoke('playlist:removeTrack', playlistId, trackId),
    reorderPlaylistTracks: (playlistId, orderedTrackIds) =>
        ipcRenderer.invoke('playlist:reorderTracks', playlistId, orderedTrackIds),

    // ========================================
    // SETTINGS
    // ========================================

    saveSettings: (settings) => ipcRenderer.invoke('settings:save', settings),
    getSettings: () => ipcRenderer.invoke('settings:get'),

    // ========================================
    // RACCOURCIS CLAVIER GLOBAUX
    // ========================================

    /**
     * S'abonne aux raccourcis clavier globaux déclenchés côté main process.
     * @param {(action: 'play-pause'|'next'|'previous'|'mute') => void} callback
     */
    /**
     * Raccourcis de changement de version personnalisables (#26).
     * Résolvent { shortcuts, status } (status par action : ok|off|invalid|conflict|unavailable)
     */
    getShortcuts: () => ipcRenderer.invoke('shortcuts:get'),
    updateShortcuts: (changes) => ipcRenderer.invoke('shortcuts:update', changes),
    suspendShortcuts: () => ipcRenderer.invoke('shortcuts:suspend'),
    resumeShortcuts: () => ipcRenderer.invoke('shortcuts:resume'),

    /**
     * Mise à jour automatique (#63). L'état (backend/updater.js) vient du main :
     * getUpdateState() au démarrage, onUpdateState() ensuite.
     */
    getUpdateState: () => ipcRenderer.invoke('updater:getState'),
    onUpdateState: (callback) => ipcRenderer.on('updater:state', (event, state) => callback(state)),
    downloadUpdate: () => ipcRenderer.invoke('updater:download'),
    installUpdate: () => ipcRenderer.invoke('updater:install'),
    dismissUpdate: () => ipcRenderer.invoke('updater:dismiss'),

    onShortcut: (callback) => ipcRenderer.on('shortcut:trigger', (event, action) => callback(action)),
});

console.log('✅ Preload script chargé - electronAPI v2.0 exposée');
