import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { toFileUrl } from '../backend/fileUrl.js';

describe('toFileUrl (#66)', () => {
    it('garde le nom de fichier entier malgré #, ? et %', () => {
        const path = '/m/t1_boss #2 50%25 ?.mp3';
        const url = new URL(toFileUrl(path));
        expect(decodeURIComponent(url.pathname)).toBe(path);
        expect(url.hash + url.search).toBe('');
    });

    it('laisse une URL telle quelle', () => {
        expect(toFileUrl('file:///m/a%20b.mp3')).toBe('file:///m/a%20b.mp3');
    });
});

describe('renderer', () => {
    const source = readFileSync(new URL('../frontend/renderer.js', import.meta.url), 'utf8');

    it('ajouter une piste ne lit que les lignes de sa propre modal (#65)', () => {
        expect(source).not.toMatch(/querySelectorAll\('\.version-input'\)/);
    });

    it('aucun nom ni id importé dans du HTML (#68)', () => {
        expect(source).not.toMatch(/\$\{(p|playlist|track)\.(id|name|title)\}/);
    });
});
