import { deflateSync, inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { clearImage, encodeImage } from '@punyts/stateui-app/core';
import type { BlockCompressor } from '@punyts/stateui-app/core';
import { RasterSources, createImageLoader, imageSourceOf, placeImage, rasterPixels } from './images.js';
import type { ImageSource } from './images.js';
import { drawingIssueError } from './render.js';
import { Unusable } from './shapeReader.js';

const HASH = '6a'.repeat(32);
const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const zlib: BlockCompressor = {
    deflate: async (bytes) => new Uint8Array(deflateSync(bytes)),
    inflate: async (bytes, maxBytes) => new Uint8Array(inflateSync(bytes, { maxOutputLength: Math.max(maxBytes, 1) }))
};
const reference = (type: string) => ({ type, codec: '', size: 10, name: 'plan', segments: { s0: { at: 0, bytes: { '@bytes': HASH, size: 10 } } } });

/** A promise with its settle functions, so a test ends a load when it wants */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void } {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((done, fail) => {
        resolve = done;
        reject = fail;
    });
    return { promise, resolve, reject };
}

describe('imageSourceOf (G1.9b, raster images in stage 1 of the media design)', () => {
    it('should take the media record of a picture, read at the src path and keyed by that path and its identity', () => {
        // Assert
        expect(imageSourceOf(reference('image/webp'), undefined, '$.app.children.plan')).toEqual({
            kind: 'file',
            key: `file:$.app.children.plan.src#10.1.${HASH}`,
            path: '$.app.children.plan.src',
            type: 'image/webp'
        });
    });

    it('should take a raster image over src, keyed by the shape path, its header and its blocks', async () => {
        // Arrange
        const image = await encodeImage(new Uint8ClampedArray(20 * 10 * 4).fill(255), 20, 10, zlib, { block: 16 });
        const changed = { ...image, pixels: { ...image.pixels, r0: { ...image.pixels.r0, c1: '#ff0000ff' } } };
        const rasters = new RasterSources();

        // Act
        const source = imageSourceOf(reference('image/png'), image as never, '$.app.children.plan', rasters);
        const again = imageSourceOf(undefined, structuredClone(image) as never, '$.app.children.plan', rasters);
        const after = imageSourceOf(undefined, changed as never, '$.app.children.plan', rasters);

        // Assert
        expect(source).toMatchObject({ kind: 'raster', path: '$.app.children.plan.raster', image });
        expect(source?.key.startsWith('raster:$.app.children.plan:20x10/16/gray8:')).toBe(true);
        expect(again).toBe(source);
        expect(after?.key).not.toBe(source?.key);
    });

    it('should give a new key when a block of the same raster value is written in place, as a linked raster is', async () => {
        // Arrange
        const image = (await encodeImage(new Uint8ClampedArray(32 * 16 * 4).fill(255), 32, 16, zlib, { block: 16 })) as unknown as { pixels: Record<string, Record<string, string>> };
        const rasters = new RasterSources();
        const first = imageSourceOf(undefined, image as never, '$.app.children.plan', rasters);

        // Act
        image.pixels.r0!.c1 = '#ff0000ff';
        const written = imageSourceOf(undefined, image as never, '$.app.children.plan', rasters);
        const unchanged = imageSourceOf(undefined, image as never, '$.app.children.plan', rasters);

        // Assert
        expect(written?.key).not.toBe(first?.key);
        expect((written as { image: { pixels: Record<string, Record<string, string>> } }).image.pixels.r0!.c1).toBe('#ff0000ff');
        expect((first as { image: { pixels: Record<string, Record<string, string>> } }).image.pixels.r0!.c1).not.toBe('#ff0000ff');
        expect(unchanged).toBe(written);
    });

    it('should let go of the raster sources of shapes not drawn since the last sweep', async () => {
        // Arrange
        const image = await encodeImage(new Uint8ClampedArray(16 * 16 * 4).fill(255), 16, 16, zlib, { block: 16 });
        const rasters = new RasterSources();
        const kept = imageSourceOf(undefined, image as never, '$.a', rasters);
        const gone = imageSourceOf(undefined, image as never, '$.b', rasters);
        rasters.sweep();

        // Act
        imageSourceOf(undefined, image as never, '$.a', rasters);
        rasters.sweep();
        const keptAgain = imageSourceOf(undefined, image as never, '$.a', rasters);
        const goneAgain = imageSourceOf(undefined, image as never, '$.b', rasters);

        // Assert
        expect(keptAgain).toBe(kept);
        expect(goneAgain?.key).not.toBe(gone?.key);
    });

    it('should treat an empty raster as unset and refuse one that is no raster image', () => {
        // Assert
        expect(imageSourceOf(undefined, {})).toBeUndefined();
        expect(imageSourceOf(reference('image/png'), {})?.kind).toBe('file');
        expect(() => imageSourceOf(undefined, { width: 2 })).toThrow('property "raster" is not a raster image');
    });

    it('should give nothing for an unset src', () => {
        // Assert
        expect(imageSourceOf(undefined)).toBeUndefined();
        expect(imageSourceOf(null)).toBeUndefined();
        expect(imageSourceOf('')).toBeUndefined();
    });

    it('should refuse data: URLs, raster ones among them, other types, and a value that is no picture', () => {
        // Assert
        for (const value of [PNG, 'data:image/svg+xml;base64,PHN2Zz4=', 'data:text/plain,hi', 'https://example.com/a.png', 'plan.png', 42, reference('image/svg+xml'), reference('application/pdf'), { source: `sha256:${HASH}` }, { ...reference('image/png'), segments: { 0: { at: 0, bytes: 'AA' } } }]) {
            expect(() => imageSourceOf(value as never)).toThrow(Unusable);
        }
        expect(() => imageSourceOf(PNG)).toThrow('property "src" is not the media record of a png, jpeg, gif or webp file');
    });
});

describe('rasterPixels (stage 1 of the media design)', () => {
    it('should decode a raster source to its RGBA pixels', async () => {
        // Arrange
        const pixels = new Uint8ClampedArray(20 * 10 * 4);
        for (let at = 0; at < pixels.length; at += 4) pixels.set([at % 256, 10, 200, 255], at);
        const image = await encodeImage(pixels, 20, 10, zlib, { block: 16 });
        const source = imageSourceOf(undefined, image as never, '$.plan');

        // Act
        const decoded = await rasterPixels(source as Extract<ImageSource, { kind: 'raster' }>, zlib);

        // Assert
        expect([...decoded]).toEqual([...pixels]);
    });

    it('should reject with not_an_image when a block does not decode', async () => {
        // Arrange
        const image = clearImage(20, 10, 16);
        const broken = { ...image, pixels: { ...image.pixels, r0: { ...image.pixels.r0, c0: 'deflate:AAAA' } } };
        const source = imageSourceOf(undefined, broken as never, '$.plan');

        // Act
        const failure = await rasterPixels(source as Extract<ImageSource, { kind: 'raster' }>, zlib).catch((error: unknown) => error);

        // Assert
        expect(failure).toEqual({ reason: 'not_an_image' });
    });
});

describe('placeImage (G1.9b)', () => {
    const box = { x: 10, y: 20, width: 200, height: 100 };

    it('should fit a wide picture inside its box and centre it (contain)', () => {
        // Assert: 400 by 100 in 200 by 100 is 200 by 50, from y 45
        expect(placeImage('contain', 400, 100, box)).toEqual({ x: 10, y: 45, width: 200, height: 50, clip: false });
    });

    it('should fill the box with a tall picture and cut it (cover)', () => {
        // Assert: 100 by 400 covering 200 by 100 is 200 by 800, centred on y 70
        expect(placeImage('cover', 100, 400, box)).toEqual({ x: 10, y: -330, width: 200, height: 800, clip: true });
    });

    it('should stretch a picture to its box', () => {
        // Assert
        expect(placeImage('stretch', 100, 400, box)).toEqual({ x: 10, y: 20, width: 200, height: 100, clip: false });
    });

    it('should place nothing for a picture or a box with no pixels', () => {
        // Assert
        expect(placeImage('contain', 0, 10, box).width).toBe(0);
        expect(placeImage('contain', 10, 10, { ...box, height: 0 }).width).toBe(0);
    });
});

describe('createImageLoader (G1.9b)', () => {
    const source = imageSourceOf({ type: 'image/png', codec: '', size: 1, name: 'a', segments: { s0: { at: 0, bytes: { '@bytes': 'a1'.repeat(32), size: 1 } } } }) as ImageSource;
    const other = imageSourceOf(reference('image/png')) as ImageSource;

    it('should load a source once, be pending until it ends, and say when it has', async () => {
        // Arrange
        const load = deferred<string>();
        const calls: string[] = [];
        let settledCount = 0;
        const loader = createImageLoader<string>({
            load: (from) => {
                calls.push(from.key);
                return load.promise;
            },
            onSettled: () => (settledCount += 1)
        });

        // Act
        const first = loader.use(source);
        const second = loader.use(source);
        const settled = loader.settled();
        load.resolve('loaded');
        await settled;

        // Assert
        expect(first).toEqual({ status: 'pending' });
        expect(second).toEqual({ status: 'pending' });
        expect(calls).toEqual([source.key]);
        expect(settledCount).toBe(1);
        expect(loader.use(source)).toEqual({ status: 'ready', value: 'loaded' });
    });

    it('should keep the reason of a failed load, and internal for a failure with none', async () => {
        // Arrange
        const loader = createImageLoader<string>({ load: (from) => Promise.reject(from.key === other.key ? { reason: 'not_found' } : new Error('x')), onSettled: () => undefined });

        // Act
        loader.use(source);
        loader.use(other);
        await loader.settled();

        // Assert
        expect(loader.use(other)).toEqual({ status: 'failed', reason: 'not_found' });
        expect(loader.use(source)).toEqual({ status: 'failed', reason: 'internal' });
    });

    it('should release the values no shape used since the last sweep, abort a load under way, and release a late one', async () => {
        // Arrange
        const released: string[] = [];
        const late = deferred<string>();
        const signals: AbortSignal[] = [];
        const loader = createImageLoader<string>({
            load: (from, signal) => {
                signals.push(signal);
                return from.key === source.key ? Promise.resolve('picture') : late.promise;
            },
            release: (value) => released.push(value),
            onSettled: () => undefined
        });
        loader.use(source);
        loader.use(other);
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        loader.sweep();

        // Act: neither is used before the next sweep
        loader.sweep();
        late.resolve('late');
        await late.promise;
        await Promise.resolve();

        // Assert
        expect(released).toEqual(['picture', 'late']);
        expect(signals.every((signal) => signal.aborted)).toBe(true);
        await expect(loader.settled()).resolves.toBeUndefined();
    });
});

describe('the SUI-RUN-FILE issue (G1.9b)', () => {
    it('should word a picture that cannot be used as SUI-RUN-FILE with the node path', () => {
        // Act
        const error = drawingIssueError({ code: 'SUI-RUN-FILE', path: '$.app.children.plan', reason: 'not_found' });

        // Assert
        expect(error.code).toBe('SUI-RUN-FILE');
        expect(error.message).toContain('drawImage at $.app.children.plan cannot use its file: not_found');
        expect(error.statePath).toBe('$.app.children.plan');
    });
});
