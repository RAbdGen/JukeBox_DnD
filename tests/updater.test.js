import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { t } from '../backend/i18n.js';
import { INITIAL_STATE, clampPercent, describeUpdate, reduceUpdate } from '../backend/updater.js';
import { readStyles } from './helpers/readStyles.js';

// #63 : mise à jour automatique depuis les GitHub Releases
const read = path => readFileSync(new URL(path, import.meta.url), 'utf-8');
const run = (events, from = INITIAL_STATE) => events.reduce(reduceUpdate, from);
const available = run([{ type: 'available', version: '2.4.0' }]);
const downloading = run([{ type: 'download' }], available);

describe('Machine d\'états de la mise à jour (#63)', () => {
    it('parcours normal : disponible → téléchargement → prête', () => {
        expect(available).toEqual({ status: 'available', version: '2.4.0' });
        expect(downloading).toEqual({ status: 'downloading', version: '2.4.0', percent: 0 });
        expect(run([{ type: 'progress', percent: 42.6 }], downloading).percent).toBe(43);
        expect(run([{ type: 'progress', percent: 50 }, { type: 'downloaded' }], downloading))
            .toEqual({ status: 'ready', version: '2.4.0' });
    });

    it('le téléchargement ne commence pas sans clic (download exige « disponible »)', () => {
        expect(run([{ type: 'download' }])).toBe(INITIAL_STATE);
        expect(run([{ type: 'progress', percent: 10 }, { type: 'downloaded' }])).toBe(INITIAL_STATE);
    });

    it('« Plus tard » masque la notification et aucune nouvelle annonce ne revient', () => {
        const later = run([{ type: 'dismiss' }], available);
        expect(later.status).toBe('dismissed');
        expect(describeUpdate(later)).toBeNull();
        expect(run([{ type: 'available', version: '2.4.0' }], later)).toBe(later);
    });

    it('« Plus tard » est refusé pendant le téléchargement', () => {
        expect(run([{ type: 'dismiss' }], downloading)).toBe(downloading);
    });

    it('une erreur de vérification est silencieuse (état inchangé, rien à afficher)', () => {
        expect(run([{ type: 'error' }])).toBe(INITIAL_STATE);
        expect(run([{ type: 'error' }], available)).toBe(available);
        expect(describeUpdate(INITIAL_STATE)).toBeNull();
    });

    it('une erreur pendant le téléchargement est visible et permet de réessayer', () => {
        const failed = run([{ type: 'error' }], downloading);
        expect(failed).toEqual({ status: 'error', version: '2.4.0' });
        expect(describeUpdate(failed).actions.map(a => a.id)).toEqual(['download', 'dismiss']);
        expect(run([{ type: 'download' }], failed).status).toBe('downloading');
    });

    it('une version absente ou un événement inconnu ne change rien', () => {
        expect(run([{ type: 'available' }])).toBe(INITIAL_STATE);
        expect(run([{ type: 'nimportequoi' }], available)).toBe(available);
    });

    it('le pourcentage est borné entre 0 et 100', () => {
        expect(clampPercent(-5)).toBe(0);
        expect(clampPercent(250)).toBe(100);
        expect(clampPercent(33.4)).toBe(33);
        expect(clampPercent(undefined)).toBe(0);
        expect(clampPercent('abc')).toBe(0);
        expect(run([{ type: 'progress', percent: 180 }], downloading).percent).toBe(100);
    });
});

describe('Affichage de la mise à jour (#63)', () => {
    it('chaque état propose les bonnes actions (jamais d\'installation sans clic)', () => {
        const ids = state => describeUpdate(state).actions.map(a => a.id);
        expect(ids(available)).toEqual(['download', 'dismiss']);
        expect(ids(downloading)).toEqual([]);
        expect(describeUpdate(downloading).progress).toBe(0);
        expect(ids({ status: 'ready', version: '2.4.0' })).toEqual(['install', 'dismiss']);
    });

    it('tous les textes existent en français et en anglais, avec la version', () => {
        for (const state of [available, downloading, { status: 'ready', version: '2.4.0' }, { status: 'error', version: '2.4.0' }]) {
            const view = describeUpdate(state);
            for (const lang of ['fr', 'en']) {
                expect(t(lang, view.messageKey, view.vars)).toContain('2.4.0');
                for (const { labelKey } of view.actions) expect(t(lang, labelKey)).not.toBe(labelKey);
            }
        }
        expect(t('en', 'update.progressLabel')).not.toBe('update.progressLabel');
    });
});

describe('Branchement electron-updater (#63)', () => {
    const main = read('../electron/main.cjs');
    const preload = read('../electron/preload.cjs');
    const pkg = JSON.parse(read('../package.json'));

    it('rien en dev, pas de téléchargement ni d\'installation automatiques', () => {
        expect(main).toMatch(/if \(!app\.isPackaged\) return/);
        expect(main).toMatch(/autoDownload = false/);
        expect(main).toMatch(/autoInstallOnAppQuit = false/);
    });

    it('les canaux IPC du main sont exposés par le preload', () => {
        for (const channel of ['updater:getState', 'updater:download', 'updater:install', 'updater:dismiss', 'updater:state']) {
            expect(main).toContain(`'${channel}'`);
            expect(preload).toContain(`'${channel}'`);
        }
    });

    it('electron-updater est une dépendance embarquée, publiée sur GitHub sans publier au build', () => {
        expect(pkg.dependencies['electron-updater']).toBeDefined();
        expect(pkg.build.publish).toMatchObject({ provider: 'github', owner: 'RAbdGen', repo: 'JukeBox_DnD' });
        for (const script of ['build', 'build:linux', 'build:win', 'build:app']) {
            expect(pkg.scripts[script]).toContain('--publish never');
        }
    });

    it('les noms d\'artefacts n\'ont pas d\'espace (GitHub les renomme, le yml ne suivrait plus)', () => {
        expect(pkg.build.nsis.artifactName).not.toMatch(/\s/);
        expect(pkg.build.linux.artifactName).not.toMatch(/\s/);
    });

    it('la Release reçoit latest.yml, latest-linux.yml et le blockmap', () => {
        const workflow = read('../.github/workflows/release.yml');
        for (const file of ['latest.yml', 'latest-linux.yml', '*.exe.blockmap']) expect(workflow).toContain(file);
    });
});

describe('Toast de mise à jour (#63)', () => {
    const css = readStyles();
    const notice = read('../frontend/updateNotice.js');

    it('barre de progression accessible, annonce polie, pas de title natif', () => {
        expect(notice).toContain("'progressbar'");
        for (const attr of ['aria-valuemin', 'aria-valuemax', 'aria-valuenow', 'aria-label']) expect(notice).toContain(attr);
        expect(notice).toMatch(/aria-live', 'polite'/);
        expect(notice).not.toMatch(/\btitle\b\s*=|setAttribute\('title'/);
    });

    it('la barre utilise les jetons de durée et des variables de thème', () => {
        const fill = /\.update-progress-fill\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
        expect(fill).toMatch(/transition-duration:\s*var\(--duration-base\)/);
        expect(fill).toMatch(/background:\s*var\(--gold-2\)/);
        expect(/\.update-percent\s*\{([^}]*)\}/.exec(css)?.[1]).toMatch(/color:\s*var\(--bone-dim\)/);
    });
});
