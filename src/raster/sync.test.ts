import { deflateSync, inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { decodeImage, encodeImage } from '@punyts/stateui-app/core';
import type { BlockCompressor, BuildError, RasterImage } from '@punyts/stateui-app/core';
import type { PaintPixels } from '../paint/fill.js';
import { createRasterSync } from './sync.js';
import type { RasterSync, SyncPainter } from './sync.js';

const zlib: BlockCompressor = {
    deflate: async (bytes) => new Uint8Array(deflateSync(bytes)),
    inflate: async (bytes, maxBytes) => new Uint8Array(inflateSync(bytes, { maxOutputLength: Math.max(maxBytes, 1) }))
};

/** zlib with a stand-in lossy codec: a webp block holds its pixels deflated, with the low bit of each channel dropped */
const lossyZlib: BlockCompressor = {
    ...zlib,
    lossy: {
        encode: async (pixels) => new Uint8Array(deflateSync(pixels.map((byte) => byte & 0xfe))),
        decode: async (bytes) => new Uint8ClampedArray(inflateSync(bytes))
    }
};

/** Lets every pending promise and timer run */
const flush = async (): Promise<void> => {
    for (let round = 0; round < 30; round += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

interface FakePainter extends SyncPainter {
    /** Paints a rectangle in one colour, as a stroke would */
    paint(x: number, y: number, width: number, height: number, rgba: [number, number, number, number]): void;
    readonly loads: number;
    readonly patched: string[];
    data(): Uint8ClampedArray;
}

function fakePainter(width: number, height: number): FakePainter {
    let data = new Uint8ClampedArray(width * height * 4);
    let loads = 0;
    const patched: string[] = [];
    const put = (x: number, y: number, pixels: PaintPixels): void => {
        for (let row = 0; row < pixels.height; row += 1) data.set(pixels.data.subarray(row * pixels.width * 4, (row + 1) * pixels.width * 4), ((y + row) * width + x) * 4);
    };
    return {
        width,
        height,
        idle: async () => undefined,
        pixels: () => ({ width, height, data: data.slice() }),
        load(pixels) {
            data = pixels.data.slice();
            loads += 1;
        },
        patch(x, y, pixels) {
            put(x, y, pixels);
            patched.push(`${x},${y}`);
            return { width: pixels.width, height: pixels.height, data: pixels.data.slice() };
        },
        reset() {
            data = new Uint8ClampedArray(width * height * 4);
        },
        paint(x, y, w, h, rgba) {
            for (let row = y; row < y + h; row += 1) for (let col = x; col < x + w; col += 1) data.set(rgba, (row * width + col) * 4);
        },
        get loads() {
            return loads;
        },
        patched,
        data: () => data
    };
}

interface Harness {
    sync: RasterSync;
    painter: FakePainter;
    state: { value: unknown };
    blocks: string[];
    images: RasterImage[];
    errors: BuildError[];
    writeErrors: unknown[];
}

function harness(value: unknown, width: number, height: number, compressor: BlockCompressor = zlib): Harness {
    const painter = fakePainter(width, height);
    const state = { value };
    const blocks: string[] = [];
    const images: RasterImage[] = [];
    const errors: BuildError[] = [];
    const writeErrors: unknown[] = [];
    const sync = createRasterSync({
        value: () => state.value,
        path: () => '$.data.sketch',
        painter: () => painter,
        setBlock: (path, block) => {
            const [, row, col] = path.split('.') as [string, string, string];
            ((state.value as RasterImage).pixels[row] as Record<string, string>)[col] = block;
            blocks.push(`${row}.${col}`);
        },
        setImage: (image) => {
            state.value = image;
            images.push(image);
        },
        compressor,
        onError: (error) => errors.push(error),
        onWritten: () => undefined,
        onWriteEnd: (error) => {
            if (error !== undefined) writeErrors.push(error);
        },
        onSettled: () => undefined
    });
    return { sync, painter, state, blocks, images, errors, writeErrors };
}

/** An RGBA buffer of one colour */
const solid = (width: number, height: number, rgba: [number, number, number, number]): Uint8ClampedArray => {
    const pixels = new Uint8ClampedArray(width * height * 4);
    for (let at = 0; at < pixels.length; at += 4) pixels.set(rgba, at);
    return pixels;
};

describe('createRasterSync', () => {
    it('should write the changed blocks of a lossy image as webp, and keep the whole image lossy when it is written again', async () => {
        // Arrange
        const pixels = solid(64, 32, [10, 90, 200, 255]).map((byte, at) => (at % 4 === 0 ? (at * 7) % 256 : byte));
        const photo = await encodeImage(pixels, 64, 32, lossyZlib, { block: 32, lossy: true });
        const field = harness(structuredClone(photo), 64, 32, lossyZlib);
        const grown = harness(structuredClone(photo), 64, 32, lossyZlib);
        field.sync.load();
        grown.sync.load();
        await flush();

        // Act
        field.painter.paint(2, 2, 4, 4, [255, 0, 0, 255]);
        field.sync.write(field.painter);
        grown.painter.paint(40, 2, 4, 4, [255, 0, 0, 128]);
        grown.sync.write(grown.painter);
        await flush();

        // Assert
        expect(field.blocks).toEqual(['r0.c0']);
        expect((field.state.value as RasterImage).pixels.r0?.c0?.startsWith('webp:')).toBe(true);
        expect(grown.images.map((image) => [image.pixel, image.block])).toEqual([['rgba8', 32]]);
        expect(grown.images[0]?.pixels.r0?.c1?.startsWith('webp:')).toBe(true);
        expect(field.errors).toEqual([]);
    });

    it('should write the whole image again as rgba8 when a stroke needs more than the held gray8 or rgb8 keeps', async () => {
        // Arrange
        const gray = await encodeImage(solid(64, 32, [90, 90, 90, 255]), 64, 32, zlib, { block: 32 });
        const rgb = await encodeImage(solid(64, 32, [10, 90, 200, 255]), 64, 32, zlib, { block: 32 });
        const grayField = harness(structuredClone(gray), 64, 32);
        const rgbField = harness(structuredClone(rgb), 64, 32);
        grayField.sync.load();
        rgbField.sync.load();
        await flush();

        // Act
        grayField.painter.paint(2, 2, 4, 4, [255, 0, 0, 255]);
        rgbField.painter.paint(40, 2, 4, 4, [255, 0, 0, 128]);
        grayField.sync.write(grayField.painter);
        rgbField.sync.write(rgbField.painter);
        await flush();

        // Assert
        expect([gray.pixel, rgb.pixel]).toEqual(['gray8', 'rgb8']);
        for (const field of [grayField, rgbField]) {
            expect(field.blocks).toEqual([]);
            expect(field.images.map((image) => [image.pixel, image.block])).toEqual([['rgba8', 32]]);
            expect(await decodeImage(field.state.value as RasterImage, zlib)).toEqual(field.painter.data());
        }
    });

    it('should write only the changed block of a held gray8 image while the strokes stay grey', async () => {
        // Arrange
        const gray = await encodeImage(solid(64, 32, [90, 90, 90, 255]), 64, 32, zlib, { block: 32 });
        const field = harness(structuredClone(gray), 64, 32);
        field.sync.load();
        await flush();

        // Act
        field.painter.paint(40, 2, 4, 4, [20, 20, 20, 255]);
        field.sync.write(field.painter);
        await flush();

        // Assert
        expect(field.blocks).toEqual(['r0.c1']);
        expect(field.images).toEqual([]);
        expect((field.state.value as RasterImage).pixel).toBe('gray8');
    });

    it('should load the blocks that decode, leave a broken one clear, and never write the whole image over it', async () => {
        // Arrange
        const image = await encodeImage(solid(64, 32, [1, 2, 3, 255]), 64, 32, zlib, { block: 32, pixel: 'rgba8' });
        (image.pixels.r0 as Record<string, string>).c1 = 'deflate:AAAA';
        const field = harness(image, 64, 32);

        // Act
        field.sync.load();
        await flush();
        field.painter.paint(0, 0, 2, 2, [200, 0, 0, 255]);
        field.sync.write(field.painter);
        await flush();

        // Assert
        expect(field.errors.map((error) => [error.code, error.statePath])).toEqual([['SUI-IMAGE-BLOCK', '$.data.sketch.pixels.r0.c1']]);
        expect([...field.painter.data().subarray(4 * 4, 5 * 4)]).toEqual([1, 2, 3, 255]);
        expect([...field.painter.data().subarray(40 * 4, 41 * 4)]).toEqual([0, 0, 0, 0]);
        expect(field.blocks).toEqual(['r0.c0']);
        expect(field.images).toEqual([]);
        expect((field.state.value as RasterImage).pixels.r0?.c1).toBe('deflate:AAAA');
    });

    it('should patch blocks written from elsewhere without a reload, and let a write under way finish', async () => {
        // Arrange
        let release: (() => void) | undefined;
        const gate = new Promise<void>((resolve) => (release = resolve));
        let held = false;
        const slow: BlockCompressor = {
            deflate: async (bytes) => {
                if (held) await gate;
                return zlib.deflate(bytes);
            },
            inflate: zlib.inflate
        };
        const field = harness(await encodeImage(new Uint8ClampedArray(64 * 32 * 4), 64, 32, zlib, { block: 32, pixel: 'rgba8' }), 64, 32, slow);
        field.sync.load();
        await flush();
        const foreign = await encodeImage(solid(32, 32, [0, 0, 255, 255]).map((byte, at) => (at % 8 === 0 ? 7 : byte)), 32, 32, zlib, { block: 32, pixel: 'rgba8' });

        // Act
        held = true;
        field.painter.paint(0, 0, 3, 3, [255, 0, 0, 200]);
        field.painter.paint(1, 1, 2, 1, [255, 9, 0, 200]);
        field.sync.write(field.painter);
        await flush();
        const busyDuringWrite = field.sync.busy;
        ((field.state.value as RasterImage).pixels.r0 as Record<string, string>).c1 = foreign.pixels.r0?.c0 as string;
        field.sync.take();
        await flush();
        const patchedBeforeRelease = [...field.painter.patched];
        release?.();
        await flush();
        field.sync.take();
        await flush();

        // Assert
        expect(busyDuringWrite).toBe(true);
        expect(patchedBeforeRelease).toEqual(['32,0']);
        expect(field.painter.loads).toBe(1);
        expect(field.blocks).toEqual(['r0.c0']);
        expect(field.painter.patched).toEqual(['32,0']);
        expect([...field.painter.data().subarray((0 * 64 + 33) * 4, (0 * 64 + 34) * 4)]).toEqual([0, 0, 255, 255]);
        expect(field.sync.busy).toBe(false);
    });

    it('should reload when the header changes', async () => {
        // Arrange
        const field = harness(await encodeImage(new Uint8ClampedArray(64 * 32 * 4), 64, 32, zlib, { block: 32, pixel: 'rgba8' }), 64, 32);
        field.sync.load();
        await flush();

        // Act
        field.state.value = await encodeImage(new Uint8ClampedArray(64 * 32 * 4), 64, 32, zlib, { block: 16, pixel: 'rgba8' });
        field.sync.take();
        await flush();

        // Assert
        expect(field.painter.loads).toBe(2);
        expect(field.painter.patched).toEqual([]);
    });
});
