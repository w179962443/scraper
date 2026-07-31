import { describe, expect, test } from 'vitest';
import { extensionFromUrl, runWithConcurrency } from '../lib/media-downloader';

describe('extensionFromUrl', () => {
    test('reads a lowercase extension from the URL path', () => {
        expect(extensionFromUrl('https://pic1.zhimg.com/v2-abc_r.JPG?source=1', 'jpg')).toBe('jpg');
        expect(extensionFromUrl('https://pic1.zhimg.com/v2-abc_r.png', 'jpg')).toBe('png');
    });

    test('falls back when there is no recognizable extension', () => {
        expect(extensionFromUrl('https://pic1.zhimg.com/v2-abc-without-extension', 'jpg')).toBe('jpg');
        expect(extensionFromUrl('not a url', 'jpg')).toBe('jpg');
    });
});

describe('runWithConcurrency', () => {
    test('processes every item exactly once', async () => {
        const items = [1, 2, 3, 4, 5];
        const seen: number[] = [];

        await runWithConcurrency(items, 2, async (item) => {
            seen.push(item);
        });

        expect(seen.slice().sort((a, b) => a - b)).toEqual(items);
    });

    test('never runs more than the configured number of tasks at once', async () => {
        const items = [1, 2, 3, 4, 5, 6];
        let active = 0;
        let maxActive = 0;

        await runWithConcurrency(items, 2, async () => {
            active += 1;
            maxActive = Math.max(maxActive, active);
            await new Promise((resolve) => setTimeout(resolve, 5));
            active -= 1;
        });

        expect(maxActive).toBeLessThanOrEqual(2);
    });
});
