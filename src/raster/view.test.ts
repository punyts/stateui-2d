import { deflateSync, inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { clearImage, encodeImage } from '@punyts/stateui-app/core';
import type { BlockCompressor, BuildError, RasterImage } from '@punyts/stateui-app/core';
import { createRasterView } from './view.js';
import type { RasterCanvas, RasterContext } from './view.js';

const zlib: BlockCompressor = {
    deflate: async (bytes) => new Uint8Array(deflateSync(bytes)),
    inflate: async (bytes, maxBytes) => new Uint8Array(inflateSync(bytes, { maxOutputLength: Math.max(maxBytes, 1) }))
};

interface Put {
    x: number;
    y: number;
    width: number;
    height: number;
    first: number[];
}

/** A canvas that records its writes, and frames run by hand */
function fakes(): { canvas: RasterCanvas; puts: Put[]; frames: (() => void)[]; runFrames: () => Promise<void> } {
    const puts: Put[] = [];
    const frames: (() => void)[] = [];
    const context: RasterContext = {
        createImageData: (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }) as ImageData,
        putImageData: (pixels, x, y) => puts.push({ x, y, width: pixels.width, height: pixels.height, first: [...pixels.data.subarray(0, 4)] }),
        clearRect: () => undefined
    };
    const canvas: RasterCanvas = { width: 300, height: 150, getContext: () => context };
    const runFrames = async (): Promise<void> => {
        for (let round = 0; round < 50; round += 1) {
            await new Promise((resolve) => setTimeout(resolve, 0));
            const due = frames.splice(0);
            for (const frame of due) frame();
        }
    };
    return { canvas, puts, frames, runFrames };
}

describe('createRasterView', () => {
    it('should size the canvas from the image and paint its rows top to bottom, one row per frame', async () => {
        // Arrange
        const { canvas, puts, frames, runFrames } = fakes();
        const errors: BuildError[] = [];
        const view = createRasterView({ canvas: () => canvas, compressor: zlib, frame: (callback) => frames.push(callback), path: () => '$.data.sketch', onError: (error) => errors.push(error) });
        const image = clearImage(100, 130);

        // Act
        view.show(image);
        await runFrames();
        await view.idle();

        // Assert
        expect([canvas.width, canvas.height]).toEqual([100, 130]);
        expect(puts.map((put) => [put.x, put.y, put.width, put.height])).toEqual([
            [0, 0, 64, 64],
            [64, 0, 36, 64],
            [0, 64, 64, 64],
            [64, 64, 36, 64],
            [0, 128, 64, 2],
            [64, 128, 36, 2]
        ]);
        expect(errors).toEqual([]);
    });

    it('should paint only the blocks whose value changed', async () => {
        // Arrange
        const { canvas, puts, frames, runFrames } = fakes();
        const view = createRasterView({ canvas: () => canvas, compressor: zlib, frame: (callback) => frames.push(callback), path: () => '$.data.sketch', onError: () => undefined });
        const pixels = new Uint8ClampedArray(128 * 128 * 4);
        const image = await encodeImage(pixels, 128, 128, zlib, { pixel: 'rgba8' });
        view.show(image);
        await runFrames();
        puts.length = 0;
        const next: RasterImage = JSON.parse(JSON.stringify(image));
        (next.pixels.r1 as Record<string, string>).c0 = '#ff0000ff';

        // Act
        view.show(next);
        await runFrames();

        // Assert
        expect(puts).toEqual([{ x: 0, y: 64, width: 64, height: 64, first: [255, 0, 0, 255] }]);
        expect(view.painted.get('r1.c0')).toBe('#ff0000ff');
    });

    it('should report a value that is no raster image, and a block that does not decode, by path', async () => {
        // Arrange
        const { canvas, frames, runFrames } = fakes();
        const errors: BuildError[] = [];
        const view = createRasterView({ canvas: () => canvas, compressor: zlib, frame: (callback) => frames.push(callback), path: () => '$.data.sketch', onError: (error) => errors.push(error) });
        const broken = clearImage(8, 8);
        (broken.pixels.r0 as Record<string, string>).c0 = 'deflate:AAAA';

        // Act
        view.show({ width: 'wide' });
        view.show(broken);
        await runFrames();

        // Assert
        expect(errors.map((error) => [error.code, error.statePath])).toEqual([
            ['SUI-IMAGE-SHAPE', '$.data.sketch'],
            ['SUI-IMAGE-BLOCK', '$.data.sketch.pixels.r0.c0']
        ]);
    });

    it('should report a broken block once while other blocks change, and again once its own value changes', async () => {
        // Arrange
        const { canvas, frames, runFrames } = fakes();
        const errors: BuildError[] = [];
        const view = createRasterView({ canvas: () => canvas, compressor: zlib, frame: (callback) => frames.push(callback), path: () => '$.data.sketch', onError: (error) => errors.push(error) });
        const image = clearImage(128, 64);
        const cells = image.pixels.r0 as Record<string, string>;
        cells.c0 = 'deflate:AAAA';
        view.show(structuredClone(image));
        await runFrames();

        // Act
        cells.c1 = '#ff0000ff';
        view.show(structuredClone(image));
        await runFrames();
        const afterOther = errors.length;
        cells.c0 = 'deflate:AAAB';
        view.show(structuredClone(image));
        await runFrames();

        // Assert
        expect(afterOther).toBe(1);
        expect(errors).toHaveLength(2);
    });
});
