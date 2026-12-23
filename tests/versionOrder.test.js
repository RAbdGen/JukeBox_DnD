import { describe, expect, it, vi } from 'vitest';
import { DatabaseManager } from '../backend/DatabaseManager.js';
import { applySourcesUpdate, buildSegmentedTrack } from '../backend/segments.js';
import { planVersionEdits, versionNames } from '../backend/versionOrder.js';

const { FakeHowl } = vi.hoisted(() => ({
    FakeHowl: class {
        state() { return 'loaded'; }
        loop() {}
        stop() {}
        playing() { return false; }
        volume() {}
        play() { return 1; }
    },
}));
vi.mock('howler', () => ({ Howl: FakeHowl, Howler: { volume: () => {} } }));
const { AudioManager } = await import('../backend/AudioManager.js');

const paths = { 1: '/1.mp3', 2: '/2.mp3', Intro: '/i.mp3' };
const ORDER = ['Intro', '2', '1'];

// Les clés entières d'un objet passent toujours en premier : « Intro, 2, 1 » redevenait « 1, 2, Intro »
describe('ordre des versions nommées par un nombre (#67)', () => {
    it('sans ordre enregistré : celui des clés, comme avant', () => {
        expect(versionNames({ localPaths: { calm: 'a', combat: 'b' } })).toEqual(['calm', 'combat']);
    });

    it('ignore un nom disparu, un doublon ou un champ importé invalide ; un nom non cité vient en fin', () => {
        expect(versionNames({ localPaths: paths, versionOrder: ['Intro', 'x', 'Intro', '2'] })).toEqual(ORDER);
        expect(versionNames({ localPaths: { a: 'a' }, versionOrder: 'a' })).toEqual(['a']);
    });

    it('réordonner est conservé après écriture et relecture du JSON', async () => {
        const manager = new DatabaseManager('/tmp/unused-jukebox-test');
        manager.db = { data: { library: [{ id: 't1', title: 'P', localPaths: { ...paths }, originalPaths: { ...paths } }], playlists: [], metadata: {} }, write: vi.fn() };

        expect(await manager.reorderTrackVersions('t1', ORDER)).toBe(true);

        expect(versionNames(JSON.parse(JSON.stringify(manager.db.data.library[0])))).toEqual(ORDER);
    });

    it('le lecteur suit cet ordre : boutons, version de lancement, défilement', () => {
        const manager = new AudioManager();
        const config = [{ id: 't1', title: 'P', versions: paths, versionOrder: ORDER }];
        manager.loadPlaylist(config);
        const track = manager.getTrack('t1');

        expect(track.getState().availableVersions).toEqual(ORDER);
        expect(manager.getLaunchVersion('t1')).toBe('Intro');
        expect(track._nextCycleVersion('Intro')).toBe('2');
        expect(track._nextCycleVersion('1')).toBe('Intro');

        manager.loadPlaylist([{ ...config[0], versionOrder: ['2', 'Intro', '1'] }]); // réordonnée sans recharger
        expect(manager.getTrack('t1')).toBe(track);
        expect(track.versionNames).toEqual(['2', 'Intro', '1']);
    });

    it('découpage : ordre des plages à la création, conservé à la retouche', () => {
        const segments = { 2: { start: 0, end: 5 }, 1: { start: 5, end: 9 } };
        const track = buildSegmentedTrack({ trackId: 't', title: 'P', sources: [{ sourcePath: '/o', localPath: '/s', segments }] });
        expect(versionNames(track)).toEqual(['2', '1']);

        applySourcesUpdate(track, [{ localPath: '/s', segments: { ...segments, 0: { start: 9, end: 12 } } }]);
        expect(versionNames(track)).toEqual(['2', '1', '0']);
    });
});

describe('planVersionEdits (#69)', () => {
    it('ne fait rien sans changement', () => {
        expect(planVersionEdits(['calm'], [{ name: 'calm', originalName: 'calm' }]))
            .toEqual({ removeFirst: [], renames: {}, removeLast: [] });
    });

    it('retire en premier une version dont un renommage reprend le nom, les autres en dernier', () => {
        expect(planVersionEdits(['calm', 'combat', 'boss'], [{ name: 'Calm', originalName: 'combat' }]))
            .toEqual({ removeFirst: ['calm'], renames: { combat: 'Calm' }, removeLast: ['boss'] });
    });

    it('un nom libéré puis repris par un ajout ne supprime rien', () => {
        expect(planVersionEdits(['calm'], [{ name: 'doux', originalName: 'calm' }, { name: 'calm' }]))
            .toEqual({ removeFirst: [], renames: { calm: 'doux' }, removeLast: [] });
    });

    it('même nom rajouté : fichier remplacé, pas retiré', () => {
        expect(planVersionEdits(['calm'], [{ name: 'calm' }]).removeLast).toEqual([]);
    });
});
