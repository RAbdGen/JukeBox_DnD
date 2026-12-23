import fs from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import { uniquePaths } from './segments.js';

/**
 * Gestionnaire de fichiers audio
 * Copie et gère les fichiers dans le dossier userData
 */
export class FileManager {
    constructor(userDataPath) {
        this.userDataPath = userDataPath;
        this.musicDir = path.join(userDataPath, 'music');
    }

    /**
     * Initialiser le gestionnaire de fichiers
     * Crée le dossier music s'il n'existe pas
     */
    async init() {
        try {
            await fs.mkdir(this.musicDir, { recursive: true });
            console.log(`✅ Dossier music créé: ${this.musicDir}`);
        } catch (error) {
            console.error('❌ Erreur création dossier music:', error);
            throw error;
        }
    }

    /**
     * Copier un fichier audio dans le dossier local
     * @param {string} sourcePath - Chemin du fichier original
     * @param {string} trackId - ID de la piste
     * @param {string} versionName - Nom de la version (calm, combat, etc.)
     * @param {string[]} [reservedPaths] - Chemins encore utilisés par d'autres versions : jamais écrasés
     * @returns {Promise<string>} Chemin local du fichier copié
     */
    async copyAudioFile(sourcePath, trackId, versionName, reservedPaths = []) {
        try {
            // Vérifier que le fichier source existe
            await fs.access(sourcePath);

            // Obtenir l'extension
            const ext = path.extname(sourcePath);

            // Créer le nom du fichier de destination. Ne jamais écraser un fichier
            // encore utilisé par une autre version (ex : fichier partagé d'une piste
            // découpée, #24) — comparaison sans casse pour Windows.
            const reserved = new Set(reservedPaths.map(p => p.toLowerCase()));
            // Caractères interdits dans un nom de fichier (Windows compris) : remplacés par
            // leur code, pour que deux noms différents donnent deux fichiers (#66)
            const safeName = versionName.replace(/[\\/:*?"<>|#%]/g, c => `_x${c.charCodeAt(0).toString(16)}_`);
            let filename = `${trackId}_${safeName}${ext}`;
            for (let n = 2; reserved.has(path.join(this.musicDir, filename).toLowerCase()); n++) {
                filename = `${trackId}_${safeName}_${n}${ext}`;
            }
            const destPath = path.join(this.musicDir, filename);

            // Copier le fichier
            await fs.copyFile(sourcePath, destPath);

            console.log(`✅ Fichier copié: ${sourcePath} → ${filename}`);

            return destPath;
        } catch (error) {
            console.error(`❌ Erreur copie fichier ${sourcePath}:`, error);
            throw error;
        }
    }

    /** Copie brute (point d'observation pour les tests) */
    _copyFile(sourcePath, destPath) {
        return fs.copyFile(sourcePath, destPath);
    }

    /**
     * Supprimer un fichier audio
     * @param {string} filePath - Chemin du fichier à supprimer
     */
    async deleteAudioFile(filePath) {
        try {
            await fs.unlink(filePath);
            console.log(`🗑️ Fichier supprimé: ${filePath}`);
            return true;
        } catch (error) {
            console.warn(`⚠️ Impossible de supprimer ${filePath}:`, error.message);
            return false;
        }
    }

    /**
     * Supprimer tous les fichiers d'une piste
     * @param {Object} track - Objet track avec localPaths
     */
    async deleteTrackFiles(track) {
        const deletedFiles = [];

        // Un fichier partagé par plusieurs versions découpées (#24) n'est supprimé qu'une fois
        for (const filePath of uniquePaths(track.localPaths)) {
            if (await this.deleteAudioFile(filePath)) {
                deletedFiles.push(filePath);
            }
        }

        console.log(`🗑️ ${deletedFiles.length} fichiers supprimés pour "${track.title}"`);
        return deletedFiles;
    }

    /**
     * Vérifier si un fichier existe
     * @param {string} filePath
     * @returns {Promise<boolean>}
     */
    async fileExists(filePath) {
        try {
            await fs.access(filePath);
            return true;
        } catch {
            return false;
        }
    }

    /**
     * Obtenir la taille d'un fichier en octets
     * @param {string} filePath
     * @returns {Promise<number>}
     */
    async getFileSize(filePath) {
        try {
            const stats = await fs.stat(filePath);
            return stats.size;
        } catch (error) {
            return 0;
        }
    }

    /**
     * Générer un ID unique pour une piste
     * @returns {string}
     */
    generateTrackId() {
        const timestamp = Date.now();
        const random = crypto.randomBytes(4).toString('hex');
        return `track_${timestamp}_${random}`;
    }

    /**
     * Générer un ID unique pour une playlist
     * @returns {string}
     */
    generatePlaylistId() {
        const timestamp = Date.now();
        const random = crypto.randomBytes(4).toString('hex');
        return `playlist_${timestamp}_${random}`;
    }

    /**
     * Obtenir l'espace utilisé par tous les fichiers audio
     * @returns {Promise<number>} Taille totale en octets
     */
    async getTotalMusicSize() {
        try {
            const files = await fs.readdir(this.musicDir);
            let totalSize = 0;

            for (const file of files) {
                const filePath = path.join(this.musicDir, file);
                totalSize += await this.getFileSize(filePath);
            }

            return totalSize;
        } catch (error) {
            return 0;
        }
    }

    /**
     * Formater une taille en octets en format lisible
     * @param {number} bytes
     * @returns {string}
     */
    formatSize(bytes) {
        if (bytes < 1024) return `${bytes} B`;
        if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(2)} KB`;
        if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
        return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
    }

    /**
     * Copie les fichiers audio d'une piste vers un dossier d'export.
     * Les noms de fichiers (déjà uniques : trackId_version.ext) sont
     * réutilisés tels quels, donc pas de collision entre pistes
     * exportées dans le même dossier plat.
     * @param {Object} track - Piste avec localPaths
     * @param {string} exportMusicDir - Dossier music/ de destination
     * @returns {Promise<Object>} { versionName: filename } (chemins relatifs)
     */
    async exportTrackFiles(track, exportMusicDir) {
        const relativePaths = {};

        const exported = new Map(); // localPath → filename, pour les fichiers partagés (#24)
        if (track.localPaths) {
            for (const [versionName, localPath] of Object.entries(track.localPaths)) {
                if (exported.has(localPath)) {
                    relativePaths[versionName] = exported.get(localPath);
                    continue;
                }
                const filename = path.basename(localPath);
                const destPath = path.join(exportMusicDir, filename);
                try {
                    await fs.copyFile(localPath, destPath);
                    relativePaths[versionName] = filename;
                    exported.set(localPath, filename);
                } catch (error) {
                    console.warn(`⚠️ Impossible d'exporter ${localPath}:`, error.message);
                }
            }
        }

        return relativePaths;
    }

    /**
     * Copie les fichiers audio d'une piste importée depuis le dossier
     * music/ de l'export vers le dossier music/ local.
     * @param {Object} relativePaths - { versionName: filename }
     * @param {string} importMusicDir - Dossier music/ de la source importée
     * @returns {Promise<Object>} { versionName: localPath } (chemins absolus locaux)
     */
    async importTrackFiles(relativePaths, importMusicDir) {
        const localPaths = {};
        const imported = new Map(); // fichier partagé par plusieurs versions découpées : copié une fois (#34)

        for (const [versionName, filename] of Object.entries(relativePaths)) {
            // filename vient de jukebox-export.json, un fichier pensé pour être
            // partagé (dual-boot, ami joueur) — donc potentiellement non fiable.
            // On rejette tout ce qui n'est pas un simple nom de fichier (pas de
            // ../ ni de séparateur) pour éviter d'écrire/lire hors de musicDir.
            // Vérif indépendante de l'OS (path.basename seul ne coupe pas les
            // "\" sous Linux, et l'export peut venir de l'autre OS du dual-boot)
            const safeName = path.basename(filename);
            const hasPathChars = /[\\/]/.test(filename);
            if (hasPathChars || safeName !== filename || safeName === '..' || safeName === '.') {
                console.warn(`⚠️ Nom de fichier suspect ignoré à l'import: ${filename}`);
                continue;
            }

            const sourcePath = path.join(importMusicDir, safeName);
            const destPath = path.join(this.musicDir, safeName);
            if (imported.has(safeName)) {
                localPaths[versionName] = imported.get(safeName);
                continue;
            }
            try {
                await this._copyFile(sourcePath, destPath);
                localPaths[versionName] = destPath;
                imported.set(safeName, destPath);
            } catch (error) {
                console.warn(`⚠️ Impossible d'importer ${safeName}:`, error.message);
            }
        }

        return localPaths;
    }
}
