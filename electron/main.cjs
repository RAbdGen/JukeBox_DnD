const { app, BrowserWindow, ipcMain, dialog, globalShortcut } = require('electron');
const path = require('path');
const fs = require('fs').promises;
const { pathToFileURL } = require('url');

// Fige le dossier userData sur le nom stable de package.json ("jukebox"),
// indépendamment de productName/branding (#21 — "JukeBox DnD" → "Jukebox
// JDR"). Sans ça, app.getPath('userData') dépend implicitement du nom de
// l'app à l'exécution : un futur changement de branding pourrait décaler
// data.json/music/ vers un nouveau dossier et faire "perdre" la
// bibliothèque de l'utilisateur au prochain lancement.
app.setPath('userData', path.join(app.getPath('appData'), 'jukebox'));

let dbManager;
let fileManager;
let mainWindow;
let t; // fonction de traduction (#22), liée une fois backend/i18n.js importé dans initManagers()
let normalizeLanguage; // idem, liée dans initManagers()
let segmentsModule; // backend/segments.js (#24), lié dans initManagers()
let shortcutsModule; // backend/shortcuts.js (#26), lié dans initManagers()
let versionShortcutStatus = {}; // { action: 'ok'|'off'|'invalid'|'conflict'|'unavailable' }
let registeredVersionShortcuts = []; // combinaisons de version actuellement enregistrées

// Les handlers 'dialog:*' ci-dessous n'attendent pas managersReadyPromise :
// t peut donc être encore undefined si l'utilisateur clique extrêmement vite
// après le lancement. Filet de sécurité plutôt qu'un crash IPC.
function dt(key, fallback) {
    return t ? t(key) : fallback;
}

// Langue courante pour les dialogues natifs (titres de dialog.showOpenDialog).
// Suivie séparément de settings.language car les handlers 'dialog:*' ci-dessous
// n'attendent pas managersReadyPromise (pas besoin des managers) et ne peuvent
// donc pas lire dbManager.getSettings() de façon sûre à tout moment.
let currentLanguage = 'fr';

// Resolves once initManagers() completes — IPC handlers await this before touching managers
let managersReadyResolve;
const managersReadyPromise = new Promise(resolve => { managersReadyResolve = resolve; });

// Wrapper : enregistre un IPC handler qui attend que les managers soient prêts
function ipcHandle(channel, handler) {
    ipcMain.handle(channel, async (event, ...args) => {
        await managersReadyPromise;
        return handler(event, ...args);
    });
}

async function initManagers() {
    const dbManagerPath = pathToFileURL(path.join(__dirname, '..', 'backend', 'DatabaseManager.js')).href;
    const fileManagerPath = pathToFileURL(path.join(__dirname, '..', 'backend', 'FileManager.js')).href;
    const i18nPath = pathToFileURL(path.join(__dirname, '..', 'backend', 'i18n.js')).href;
    const segmentsPath = pathToFileURL(path.join(__dirname, '..', 'backend', 'segments.js')).href;
    const shortcutsPath = pathToFileURL(path.join(__dirname, '..', 'backend', 'shortcuts.js')).href;

    const { DatabaseManager } = await import(dbManagerPath);
    const { FileManager } = await import(fileManagerPath);
    const { t: translate, normalizeLanguage: normalizeLang } = await import(i18nPath);
    t = (key, vars) => translate(currentLanguage, key, vars);
    normalizeLanguage = normalizeLang;
    segmentsModule = await import(segmentsPath);
    shortcutsModule = await import(shortcutsPath);

    const userDataPath = app.getPath('userData');

    dbManager = new DatabaseManager(userDataPath);
    await dbManager.init();

    fileManager = new FileManager(userDataPath);
    await fileManager.init();

    const settings = await dbManager.getSettings();
    currentLanguage = normalizeLanguage(settings?.language);
    await app.whenReady(); // globalShortcut n'est utilisable qu'une fois l'app prête
    registerVersionShortcuts(shortcutsModule.resolveShortcuts(settings?.shortcuts));

    console.log('✅ Database et FileManager initialisés');
    managersReadyResolve();
}

// Couleurs avant que le renderer envoie celles du thème (palette « nuit ») et hauteur de #titlebar
const TITLEBAR_FALLBACK = { color: '#100f0c', symbolColor: '#a99f86' };
const TITLEBAR_HEIGHT = 32;
const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

function createWindow() {
    mainWindow = new BrowserWindow({
        width: 1400,
        height: 950,
        minWidth: 360, // en dessous, la mise en page (responsive.css, #58) ne tient plus
        minHeight: 480,
        show: false, // Affiché seulement via ready-to-show, évite le flash blanc
        icon: path.join(__dirname, '..', 'build', 'icon.png'),
        autoHideMenuBar: true,
        // Barre de titre propre au thème (#54) : le système ne dessine plus que ses boutons
        // (réduire/agrandir/fermer, y compris la disposition Windows 11), par-dessus #titlebar
        ...(process.platform === 'darwin' ? {} : {
            titleBarStyle: 'hidden',
            titleBarOverlay: { color: TITLEBAR_FALLBACK.color, symbolColor: TITLEBAR_FALLBACK.symbolColor, height: TITLEBAR_HEIGHT },
        }),
        webPreferences: {
            preload: path.join(__dirname, 'preload.cjs'),
            contextIsolation: true,
            nodeIntegration: false,
            webSecurity: false,
            backgroundThrottling: false, // Pas de throttling quand l'app est en arrière-plan
        },
    });

    mainWindow.setMenu(null);

    // Afficher la fenêtre seulement quand le renderer a fini son premier paint
    mainWindow.once('ready-to-show', () => {
        mainWindow.show();
    });

    if (process.env.NODE_ENV === 'development') {
        mainWindow.loadURL('http://localhost:3000');
        // DevTools : ouvrir manuellement avec F12 ou Ctrl+Shift+I
    } else {
        mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
    }

    mainWindow.on('closed', () => {
        mainWindow = null;
    });
}

// ========================================
// Raccourcis clavier globaux (fonctionnent même sans focus sur la fenêtre)
// ========================================

function registerGlobalShortcuts() {
    const send = (action) => {
        if (mainWindow) mainWindow.webContents.send('shortcut:trigger', action);
    };

    // Pas de touche média standard pour "mute" → combinaison custom
    const shortcuts = {
        'MediaPlayPause': () => send('play-pause'),
        'MediaNextTrack': () => send('next'),
        'MediaPreviousTrack': () => send('previous'),
        'CommandOrControl+Alt+M': () => send('mute'),
    };

    for (const [accelerator, handler] of Object.entries(shortcuts)) {
        const registered = globalShortcut.register(accelerator, handler);
        if (!registered) {
            console.warn(`⚠️ Impossible d'enregistrer le raccourci "${accelerator}" (déjà pris par une autre application ?)`);
        }
    }
}

/**
 * Raccourcis globaux de changement de version (#26), personnalisables : on
 * désenregistre les précédents puis on enregistre ceux de `config`. Un
 * raccourci invalide, en conflit ou déjà pris par une autre application
 * n'est pas enregistré ; son statut est renvoyé aux Réglages.
 */
function registerVersionShortcuts(config) {
    registeredVersionShortcuts.forEach(accelerator => globalShortcut.unregister(accelerator));
    registeredVersionShortcuts = [];

    const issues = shortcutsModule.findShortcutIssues(config);
    const actionMessages = { versionNext: 'version-next', version1: 'version-1', version2: 'version-2', version3: 'version-3' };
    versionShortcutStatus = {};

    for (const action of shortcutsModule.SHORTCUT_ACTIONS) {
        const accelerator = config[action];
        if (!accelerator) {
            versionShortcutStatus[action] = 'off';
        } else if (issues[action]) {
            versionShortcutStatus[action] = issues[action];
        } else if (globalShortcut.register(accelerator, () => {
            if (mainWindow) mainWindow.webContents.send('shortcut:trigger', actionMessages[action]);
        })) {
            registeredVersionShortcuts.push(accelerator);
            versionShortcutStatus[action] = 'ok';
        } else {
            console.warn(`⚠️ Raccourci "${accelerator}" indisponible (déjà pris par une autre application ?)`);
            versionShortcutStatus[action] = 'unavailable';
        }
    }
    return versionShortcutStatus;
}

// ========================================
// IPC HANDLERS - Dialogues (pas besoin des managers)
// ========================================

// Depuis Electron 43, sans defaultPath les dialogues s'ouvrent toujours sur
// Téléchargements : l'OS ne retient plus le dernier dossier visité. On le
// retient nous-mêmes, partagé par tous les dialogues, le temps de la session.
let lastDialogPath;

async function showOpenDialog(options) {
    const result = await dialog.showOpenDialog(mainWindow, { defaultPath: lastDialogPath, ...options });
    if (!result.canceled && result.filePaths.length > 0) {
        const picked = result.filePaths[0];
        lastDialogPath = options.properties.includes('openDirectory') ? picked : path.dirname(picked);
    }
    return result;
}

ipcMain.handle('dialog:openFiles', async () => {
    const result = await showOpenDialog({
        properties: ['openFile', 'multiSelections'],
        filters: [
            { name: 'Audio', extensions: ['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac'] }
        ],
        title: dt('dialog.selectAudioFiles', 'Sélectionner des fichiers audio')
    });

    if (result.canceled) return [];

    console.log(`📁 ${result.filePaths.length} fichiers sélectionnés`);
    return result.filePaths;
});

// Lecture brute d'un fichier audio pour dessiner sa waveform (onglet Découpage, #24).
// Limité aux extensions audio proposées par dialog:openFiles.
const AUDIO_FILE_EXTENSIONS = ['.mp3', '.wav', '.ogg', '.m4a', '.flac', '.aac'];
ipcMain.handle('audio:readFile', async (event, filePath) => {
    assertAudioPath(filePath);
    return fs.readFile(filePath); // Buffer → Uint8Array côté renderer
});

function assertAudioPath(filePath) {
    if (typeof filePath !== 'string' || !AUDIO_FILE_EXTENSIONS.includes(path.extname(filePath).toLowerCase())) {
        throw new Error('Fichier audio non pris en charge');
    }
}

// Analyse des longs fichiers (#36) : un fichier d'1 h décodé d'un bloc montait
// à ~3 Go (MP3) / ~6 Go (WAV). Ici il est lu par blocs, jamais en entier.
const SCAN_BLOCK_BYTES = 4 * 1024 * 1024;
const MAX_RANGE_BYTES = 16 * 1024 * 1024;
let audioScanModule;
async function loadAudioScan() {
    audioScanModule ||= await import(pathToFileURL(path.join(__dirname, '..', 'backend', 'audioScan.js')).href);
    return audioScanModule;
}

async function readBlocks(handle, from, to, onBlock, blockBytes = SCAN_BLOCK_BYTES) {
    const buffer = Buffer.alloc(blockBytes);
    for (let position = from; position < to;) {
        const { bytesRead } = await handle.read(buffer, 0, Math.min(blockBytes, to - position), position);
        if (bytesRead === 0) break;
        onBlock(buffer.subarray(0, bytesRead));
        position += bytesRead;
    }
}

/**
 * WAV → { kind: 'peaks', duration, min, max } (pics calculés ici) ;
 * MP3 → { kind: 'chunks', duration, chunks } (tranches lues par audio:readRange) ;
 * sinon { kind: 'full' } : le renderer décode le fichier entier (audio:readFile).
 */
ipcMain.handle('audio:waveform', async (event, filePath) => {
    assertAudioPath(filePath);
    const scan = await loadAudioScan();
    const extension = path.extname(filePath).toLowerCase();
    const handle = await fs.open(filePath, 'r');
    try {
        const { size } = await handle.stat();
        if (extension === '.wav') {
            const head = Buffer.alloc(Math.min(size, scan.WAV_HEADER_BYTES));
            await handle.read(head, 0, head.length, 0);
            const header = scan.parseWavHeader(head, size);
            if (!header) return { kind: 'full' };
            const totalFrames = header.dataLength / header.blockAlign;
            const peaks = scan.createPeakAccumulator({ ...header, totalFrames });
            const blockBytes = SCAN_BLOCK_BYTES - (SCAN_BLOCK_BYTES % header.blockAlign);
            await readBlocks(handle, header.dataOffset, header.dataOffset + header.dataLength, block => peaks.push(block), blockBytes);
            const { min, max } = peaks.finish();
            return { kind: 'peaks', duration: totalFrames / header.sampleRate, min, max };
        }
        if (extension === '.mp3') {
            const scanner = scan.createMp3Scanner({ fileSize: size });
            await readBlocks(handle, 0, size, block => scanner.push(block));
            const result = scanner.finish();
            return result ? { kind: 'chunks', ...result } : { kind: 'full' };
        }
        return { kind: 'full' };
    } finally {
        await handle.close();
    }
});

ipcMain.handle('audio:readRange', async (event, filePath, offset, length) => {
    assertAudioPath(filePath);
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length <= 0 || length > MAX_RANGE_BYTES) {
        throw new Error('Plage invalide');
    }
    const handle = await fs.open(filePath, 'r');
    try {
        const buffer = Buffer.alloc(length);
        const { bytesRead } = await handle.read(buffer, 0, length, offset);
        return buffer.subarray(0, bytesRead);
    } finally {
        await handle.close();
    }
});

ipcMain.handle('dialog:openFolder', async () => {
    const result = await showOpenDialog({
        properties: ['openDirectory'],
        title: dt('dialog.selectMusicFolder', 'Sélectionner un dossier de musique')
    });

    if (result.canceled || result.filePaths.length === 0) return null;

    console.log(`📂 Dossier sélectionné: ${result.filePaths[0]}`);
    return result.filePaths[0];
});

ipcMain.handle('dialog:scanFolder', async (event, folderPath) => {
    try {
        const files = await fs.readdir(folderPath);
        const audioExtensions = ['.mp3', '.wav', '.ogg', '.m4a', '.flac', '.aac'];

        const audioFiles = files
            .filter(file => audioExtensions.includes(path.extname(file).toLowerCase()))
            .map(file => path.join(folderPath, file));

        console.log(`🎵 ${audioFiles.length} fichiers audio trouvés`);
        return audioFiles;
    } catch (error) {
        console.error('❌ Erreur scan dossier:', error);
        return [];
    }
});

// ========================================
// IPC HANDLERS - Library
// ========================================

ipcHandle('library:addTrack', async (event, trackData, selectedPlaylists) => {
    try {
        const trackId = fileManager.generateTrackId();

        // Copier les fichiers audio en parallèle
        const copiedPairs = await Promise.all(
            Object.entries(trackData.versions).map(async ([versionName, sourcePath]) => {
                const localPath = await fileManager.copyAudioFile(sourcePath, trackId, versionName);
                return [versionName, localPath];
            })
        );
        const localPaths = Object.fromEntries(copiedPairs);

        const track = {
            id: trackId,
            title: trackData.title,
            originalPaths: trackData.versions,
            localPaths,
            versionOrder: trackData.versionOrder, // ordre de saisie (#67)
            defaultVersion: trackData.defaultVersion || 'calm',
            defaultVolume: trackData.defaultVolume ?? 0.5,
            crossfadeDurationSeconds: trackData.crossfadeDurationSeconds, // normalisée par DatabaseManager (#28)
            metadata: {
                addedAt: new Date().toISOString(),
                modifiedAt: new Date().toISOString()
            },
            inPlaylists: selectedPlaylists || []
        };

        await dbManager.addTrackToLibrary(track);

        // Ajouter à toutes les playlists en parallèle
        await Promise.all(
            selectedPlaylists.map(playlistId => dbManager.addTrackIdToPlaylist(playlistId, trackId))
        );

        console.log(`✅ Piste "${track.title}" ajoutée`);
        return track;
    } catch (error) {
        console.error('❌ Erreur addTrack:', error);
        throw error;
    }
});

// Musique découpée (#24, plusieurs fichiers #45) : chaque fichier source est
// copié une fois, ses versions découpées pointent dessus ; jamais modifié.
ipcHandle('library:addSegmentedTrack', async (event, trackData, selectedPlaylists = []) => {
    try {
        const trackId = fileManager.generateTrackId();
        let saved = null;
        return await segmentsModule.persistSources({
            requests: (trackData.sources || []).map(source => ({ sourcePath: source.sourcePath, segments: source.segments })),
            copyFile: (sourcePath, reserved) => fileManager.copyAudioFile(sourcePath, trackId, segmentsModule.SOURCE_VERSION_KEY, reserved),
            // Piste enregistrée puis échec sur une playlist : ses fichiers doivent rester (#34)
            deleteFile: path => (saved ? Promise.resolve(false) : fileManager.deleteAudioFile(path)),
            persist: async sources => {
                const track = segmentsModule.buildSegmentedTrack({
                    trackId,
                    title: trackData.title,
                    sources: sources.map(source => ({ ...source, sourcePath: source.originalPath })),
                    selectedPlaylists,
                });
                saved = await dbManager.addTrackToLibrary(track);
                await Promise.all(selectedPlaylists.map(playlistId => dbManager.addTrackIdToPlaylist(playlistId, trackId)));
                console.log(`✂️ Piste découpée "${track.title}" ajoutée`);
                return { result: saved };
            },
        });
    } catch (error) {
        console.error('❌ Erreur addSegmentedTrack:', error);
        throw error;
    }
});

ipcHandle('library:updateSources', async (event, trackId, requests, launchVersion) => {
    try {
        const track = await dbManager.getTrack(trackId);
        if (!track) throw new Error(`Track ${trackId} introuvable`);
        return await segmentsModule.persistSources({
            requests: Array.isArray(requests) ? requests.map(r => ({ sourcePath: r?.sourcePath, localPath: r?.localPath, segments: r?.segments })) : [],
            reservedPaths: segmentsModule.uniquePaths(track.localPaths),
            copyFile: (sourcePath, reserved) => fileManager.copyAudioFile(sourcePath, trackId, segmentsModule.SOURCE_VERSION_KEY, reserved),
            deleteFile: path => fileManager.deleteAudioFile(path),
            persist: (sources, copied) => dbManager.updateSources(trackId, sources, { launchVersion, newLocalPaths: copied }),
        });
    } catch (error) {
        console.error('❌ Erreur updateSources:', error);
        throw error;
    }
});

ipcHandle('library:getLibrary', async () => {
    try {
        return await dbManager.getLibrary();
    } catch (error) {
        console.error('❌ Erreur getLibrary:', error);
        return [];
    }
});

ipcHandle('library:getTrack', async (event, trackId) => {
    try {
        return await dbManager.getTrack(trackId);
    } catch (error) {
        console.error('❌ Erreur getTrack:', error);
        return null;
    }
});

ipcHandle('library:updateTrack', async (event, trackId, updates) => {
    try {
        return await dbManager.updateTrack(trackId, updates);
    } catch (error) {
        console.error('❌ Erreur updateTrack:', error);
        throw error;
    }
});

ipcHandle('library:deleteTrack', async (event, trackId) => {
    try {
        const track = await dbManager.getTrack(trackId);
        await fileManager.deleteTrackFiles(track);
        return await dbManager.deleteTrack(trackId);
    } catch (error) {
        console.error('❌ Erreur deleteTrack:', error);
        throw error;
    }
});

ipcHandle('library:addVersion', async (event, trackId, versionName, filePath) => {
    try {
        // Fichiers des autres versions (dont le fichier partagé d'une piste découpée,
        // #24) : jamais écrasés, même par une version nommée « source »
        const track = await dbManager.getTrack(trackId);
        const reservedPaths = Object.entries(track?.localPaths || {})
            .filter(([name]) => name !== versionName)
            .map(([, localPath]) => localPath);
        const localPath = await fileManager.copyAudioFile(filePath, trackId, versionName, reservedPaths);
        return await dbManager.addVersionToTrack(trackId, versionName, filePath, localPath);
    } catch (error) {
        console.error('❌ Erreur addVersion:', error);
        throw error;
    }
});

ipcHandle('library:removeVersion', async (event, trackId, versionName) => {
    try {
        const track = await dbManager.getTrack(trackId);
        const localPath = track?.localPaths?.[versionName];
        // Fichier partagé par d'autres versions découpées (#24) : on le garde
        const shared = segmentsModule.isPathSharedByOtherVersion(track, versionName);
        const removed = await dbManager.removeVersionFromTrack(trackId, versionName);
        if (removed && localPath && !shared) {
            await fileManager.deleteAudioFile(localPath);
        }
        return removed;
    } catch (error) {
        console.error('❌ Erreur removeVersion:', error);
        throw error;
    }
});

ipcHandle('library:renameVersions', async (event, trackId, renames) => {
    try {
        return await dbManager.renameVersions(trackId, renames);
    } catch (error) {
        console.error('❌ Erreur renameVersions:', error);
        throw error;
    }
});

ipcHandle('library:reorderVersions', async (event, trackId, orderedVersionNames) => {
    try {
        return await dbManager.reorderTrackVersions(trackId, orderedVersionNames);
    } catch (error) {
        console.error('❌ Erreur reorderVersions:', error);
        return false;
    }
});

// Export : dossier destination → jukebox-export.json + music/ (copie des
// fichiers avec des chemins relatifs, portables entre machines/OS)
ipcHandle('library:exportLibrary', async () => {
    const result = await showOpenDialog({
        properties: ['openDirectory', 'createDirectory'],
        title: t('dialog.selectExportDestination'),
    });

    if (result.canceled || result.filePaths.length === 0) return null;

    try {
        const destDir = result.filePaths[0];
        const musicDir = path.join(destDir, 'music');
        await fs.mkdir(musicDir, { recursive: true });

        const rawLibrary = await dbManager.getLibrary();
        const exportTracks = [];
        for (const track of rawLibrary) {
            const relativePaths = await fileManager.exportTrackFiles(track, musicDir);
            exportTracks.push({ ...track, localPaths: relativePaths });
        }

        const playlists = await dbManager.getPlaylists();
        const exportPayload = {
            version: '1.0',
            exportedAt: new Date().toISOString(),
            library: exportTracks,
            playlists,
        };

        await fs.writeFile(
            path.join(destDir, 'jukebox-export.json'),
            JSON.stringify(exportPayload, null, 2),
            'utf-8'
        );

        console.log(`✅ Export terminé : ${exportTracks.length} piste(s) → ${destDir}`);
        return { path: destDir, trackCount: exportTracks.length, playlistCount: playlists.length };
    } catch (error) {
        console.error('❌ Erreur exportLibrary:', error);
        throw error;
    }
});

// Import : dossier exporté (jukebox-export.json + music/) → fusion dans
// la DB locale, sans jamais rien remplacer (voir mergeImportedLibrary)
ipcHandle('library:importLibrary', async () => {
    const result = await showOpenDialog({
        properties: ['openDirectory'],
        title: t('dialog.selectImportFolder'),
    });

    if (result.canceled || result.filePaths.length === 0) return null;

    try {
        const sourceDir = result.filePaths[0];
        const jsonPath = path.join(sourceDir, 'jukebox-export.json');
        const musicDir = path.join(sourceDir, 'music');

        const raw = await fs.readFile(jsonPath, 'utf-8');
        const importPayload = JSON.parse(raw);

        const importManagerPath = pathToFileURL(path.join(__dirname, '..', 'backend', 'ImportManager.js')).href;
        const { importLibraryPayload } = await import(importManagerPath);
        const stats = await importLibraryPayload(importPayload, musicDir, dbManager, fileManager);

        console.log(`✅ Import terminé depuis ${sourceDir}`);
        return stats;
    } catch (error) {
        console.error('❌ Erreur importLibrary:', error);
        throw error;
    }
});

// ========================================
// IPC HANDLERS - Playlists
// ========================================

ipcHandle('playlist:getAll', async () => {
    try {
        return await dbManager.getPlaylists();
    } catch (error) {
        console.error('❌ Erreur getPlaylists:', error);
        return [];
    }
});

ipcHandle('playlist:get', async (event, id) => {
    try {
        return await dbManager.getPlaylist(id);
    } catch (error) {
        console.error('❌ Erreur getPlaylist:', error);
        return null;
    }
});

ipcHandle('playlist:getWithTracks', async (event, id) => {
    try {
        return await dbManager.getPlaylistWithTracks(id);
    } catch (error) {
        console.error('❌ Erreur getPlaylistWithTracks:', error);
        return null;
    }
});

ipcHandle('playlist:save', async (event, playlist) => {
    try {
        return await dbManager.savePlaylist(playlist);
    } catch (error) {
        console.error('❌ Erreur savePlaylist:', error);
        throw error;
    }
});

ipcHandle('playlist:create', async (event, playlistName) => {
    try {
        const playlist = {
            id: fileManager.generatePlaylistId(),
            name: playlistName,
            trackIds: [],
            createdAt: new Date().toISOString()
        };
        return await dbManager.savePlaylist(playlist);
    } catch (error) {
        console.error('❌ Erreur createPlaylist:', error);
        throw error;
    }
});

ipcHandle('playlist:delete', async (event, id) => {
    try {
        return await dbManager.deletePlaylist(id);
    } catch (error) {
        console.error('❌ Erreur deletePlaylist:', error);
        return false;
    }
});

ipcHandle('playlist:addTrack', async (event, playlistId, trackId) => {
    try {
        return await dbManager.addTrackIdToPlaylist(playlistId, trackId);
    } catch (error) {
        console.error('❌ Erreur addTrackToPlaylist:', error);
        throw error;
    }
});

ipcHandle('playlist:removeTrack', async (event, playlistId, trackId) => {
    try {
        return await dbManager.removeTrackIdFromPlaylist(playlistId, trackId);
    } catch (error) {
        console.error('❌ Erreur removeTrackFromPlaylist:', error);
        return false;
    }
});

ipcHandle('playlist:reorderTracks', async (event, playlistId, orderedTrackIds) => {
    try {
        return await dbManager.reorderPlaylistTracks(playlistId, orderedTrackIds);
    } catch (error) {
        console.error('❌ Erreur reorderPlaylistTracks:', error);
        return false;
    }
});

// ========================================
// IPC HANDLERS - Settings
// ========================================

ipcHandle('window:setTitleBarTheme', async (event, { color, symbolColor } = {}) => {
    // Valeurs venues du renderer : uniquement des couleurs hexadécimales
    if (!HEX_COLOR.test(color) || !HEX_COLOR.test(symbolColor)) return false;
    if (!mainWindow || mainWindow.isDestroyed() || process.platform === 'darwin') return false;
    mainWindow.setTitleBarOverlay({ color, symbolColor, height: TITLEBAR_HEIGHT });
    return true;
});

ipcHandle('settings:save', async (event, settings) => {
    try {
        const result = await dbManager.saveSettings(settings);
        // Suit la langue choisie pour les titres de dialogues natifs (#22) —
        // dialog:openFiles/openFolder ne passent pas par ipcHandle donc ne
        // peuvent pas relire dbManager.getSettings() à la demande.
        if (Object.hasOwn(settings, 'language')) {
            currentLanguage = normalizeLanguage(settings.language);
        }
        return result;
    } catch (error) {
        console.error('❌ Erreur saveSettings:', error);
        throw error;
    }
});

ipcHandle('settings:get', async () => {
    try {
        return await dbManager.getSettings();
    } catch (error) {
        console.error('❌ Erreur getSettings:', error);
        return null;
    }
});

// Raccourcis de version (#26) : lecture et modification depuis les Réglages
ipcHandle('shortcuts:get', async () => {
    const settings = await dbManager.getSettings();
    return { shortcuts: shortcutsModule.resolveShortcuts(settings?.shortcuts), status: versionShortcutStatus };
});

// Pendant la capture d'une combinaison dans les Réglages, les raccourcis de
// version enregistrés intercepteraient la frappe au niveau du système : on les
// suspend, puis on les rétablit (annulation) ou on enregistre les nouveaux.
ipcHandle('shortcuts:suspend', async () => {
    registeredVersionShortcuts.forEach(accelerator => globalShortcut.unregister(accelerator));
    registeredVersionShortcuts = [];
});

ipcHandle('shortcuts:resume', async () => {
    const settings = await dbManager.getSettings();
    return { shortcuts: shortcutsModule.resolveShortcuts(settings?.shortcuts), status: registerVersionShortcuts(shortcutsModule.resolveShortcuts(settings?.shortcuts)) };
});

ipcHandle('shortcuts:update', async (event, changes) => {
    const settings = await dbManager.getSettings();
    const shortcuts = { ...shortcutsModule.resolveShortcuts(settings?.shortcuts) };
    for (const action of shortcutsModule.SHORTCUT_ACTIONS) {
        if (Object.hasOwn(changes || {}, action)) shortcuts[action] = changes[action] || null;
    }
    await dbManager.saveSettings({ shortcuts });
    return { shortcuts, status: registerVersionShortcuts(shortcuts) };
});

// ========================================
// Mise à jour automatique (#63) — états et textes : backend/updater.js
// ========================================

let autoUpdater; // electron-updater, seulement dans l'app empaquetée
let reduceUpdate; // backend/updater.js, lié dans setupUpdater()
let updateState = { status: 'idle' };

function dispatchUpdate(event) {
    const next = reduceUpdate ? reduceUpdate(updateState, event) : updateState;
    if (next === updateState) return false;
    updateState = next;
    if (mainWindow) mainWindow.webContents.send('updater:state', updateState);
    return true;
}

// Pas de ipcHandle : indépendants des managers, et inertes tant que l'updater n'est pas actif (dev)
ipcMain.handle('updater:getState', () => updateState);
ipcMain.handle('updater:download', () => {
    // Le 'error' d'electron-updater et ce catch aboutissent au même état : erreur visible (téléchargement lancé par l'utilisateur)
    if (dispatchUpdate({ type: 'download' })) autoUpdater.downloadUpdate().catch(() => dispatchUpdate({ type: 'error' }));
});
ipcMain.handle('updater:install', () => {
    // Jamais automatique : l'app sert en live pendant des sessions de JDR
    if (updateState.status === 'ready') autoUpdater.quitAndInstall(true, true);
});
ipcMain.handle('updater:dismiss', () => { dispatchUpdate({ type: 'dismiss' }); });

async function setupUpdater() {
    if (!app.isPackaged) return; // jamais en dev
    ({ reduceUpdate } = await import(pathToFileURL(path.join(__dirname, '..', 'backend', 'updater.js')).href));
    ({ autoUpdater } = require('electron-updater'));
    autoUpdater.autoDownload = false; // le téléchargement commence au clic sur « Mettre à jour »
    autoUpdater.autoInstallOnAppQuit = false; // pas d'installation surprise à la fermeture
    autoUpdater.on('update-available', (info) => dispatchUpdate({ type: 'available', version: info.version }));
    autoUpdater.on('download-progress', (progress) => dispatchUpdate({ type: 'progress', percent: progress.percent }));
    autoUpdater.on('update-downloaded', () => dispatchUpdate({ type: 'downloaded' }));
    // Hors téléchargement lancé par l'utilisateur, l'erreur (hors ligne, pas de Release…) est ignorée par le reducer
    autoUpdater.on('error', (error) => {
        console.warn('Mise à jour :', error?.message);
        dispatchUpdate({ type: 'error' });
    });

    // Une fois la page chargée, sans retarder l'affichage de la fenêtre
    const check = () => setTimeout(() => autoUpdater.checkForUpdates().catch(() => {}), 5000);
    if (mainWindow.webContents.isLoading()) mainWindow.webContents.once('did-finish-load', check);
    else check();
}

// ========================================
// Lifecycle de l'app
// ========================================

app.whenReady().then(() => {
    // Lancer la fenêtre et l'init des managers en parallèle.
    // La fenêtre commence à charger immédiatement ; les IPC handlers
    // attendent managersReadyPromise avant d'exécuter.
    createWindow();
    initManagers();
    registerGlobalShortcuts();
    setupUpdater().catch((error) => console.warn('Updater indisponible :', error?.message));
});

app.on('will-quit', () => {
    globalShortcut.unregisterAll();
});

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
        app.quit();
    }
});

app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
    }
});
