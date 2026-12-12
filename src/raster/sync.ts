import { RasterError, blocksOf, copyBlock, decodeBlock, decodeImage, diffPixels, encodeBlocks, encodeImage, encodingCovers, isLossyImage, pickPixelEncoding, placeBlock, readRasterImage } from '@punyts/stateui-app/core';
import type { BlockCompressor, BlockRef, BuildError, RasterHeader, RasterImage } from '@punyts/stateui-app/core';
import type { PaintPixels } from '../paint/fill.js';

/** The part of the painting engine (`createPainter`) the sync works with */
export interface SyncPainter {
    readonly width: number;
    readonly height: number;
    idle(): Promise<void>;
    pixels(): PaintPixels | undefined;
    load(pixels: PaintPixels): void;
    patch(x: number, y: number, pixels: PaintPixels): PaintPixels | undefined;
    reset(): void;
}

/** What a raster sync needs from its field */
export interface RasterSyncOptions {
    /** The value the field holds now (the image, or anything else) */
    readonly value: () => unknown;
    /** The state path of the image, for the errors */
    readonly path: () => string;
    /** The painter for the painting's size now, made when there is none or the size changed (which calls `invalidate`) */
    readonly painter: () => SyncPainter | undefined;
    /** Writes one block at `pixels.r<row>.c<col>` below the value */
    readonly setBlock: (path: string, value: string) => void;
    /** Writes the whole image as the value */
    readonly setImage: (image: RasterImage) => void;
    readonly compressor: BlockCompressor;
    /** Called with each problem of the image or of a block (catalog errors: paths and names, never pixels) */
    readonly onError: (error: BuildError) => void;
    /** Called with the keys of the blocks a write wrote (`r0.c1`) */
    readonly onWritten: (blocks: string[]) => void;
    /** Called when a write ends: with nothing when it went well, with the error when it failed */
    readonly onWriteEnd: (error?: unknown) => void;
    /** Called whenever a load, a write or a patch ends */
    readonly onSettled: () => void;
}

/** Keeps a painting and the raster image it is written to in step, block by block */
export interface RasterSync {
    /** Decodes the held image onto the painting as its new start (undo is reset); a value with no image empties it */
    load(): void;
    /**
     * Takes a change of the value: its own writes coming back are ignored, blocks someone else wrote under the same
     * header are decoded and patched into the painting (undo and writes under way are kept), anything else loads
     */
    take(): void;
    /** Writes the blocks of the painting that changed since the image was read or written */
    write(engine: SyncPainter): void;
    /** Makes every load and write begun so far stale (a reset, a new painter) */
    invalidate(): void;
    /** The size of the image held, or being loaded; undefined when the value holds no image the sync knows */
    size(): { width: number; height: number } | undefined;
    /** Whether a load of the held image is under way */
    readonly loading: boolean;
    /** Whether a load, a write or a patch is under way */
    readonly busy: boolean;
    dispose(): void;
}

const headerKey = (header: RasterHeader): string => `${header.width}x${header.height}/${header.block}/${header.pixel}`;
const keyOf = (ref: Pick<BlockRef, 'rowKey' | 'colKey'>): string => `${ref.rowKey}.${ref.colKey}`;
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Makes the sync of a painting field. It remembers the header, the value of each block and the pixels of the image as
 * it last read or wrote them. A write diffs the painting against those pixels and writes only the blocks that changed,
 * in the held image's encoding and codec (a lossy image's blocks as `webp`, through the compressor's lossy codec); when the painting needs more than that encoding keeps (colour in `gray8`, alpha in
 * `rgb8`) the whole image is written again as `rgba8`. A value with no image is written whole, in `rgba8`; a value
 * that holds an image the sync has not read is never written whole over. A block that does not decode is reported and
 * left clear, and the other blocks still load. Writes are chained, so each diffs against the one before
 */
export function createRasterSync(options: RasterSyncOptions): RasterSync {
    let knownHeader = '';
    const knownBlocks = new Map<string, string>();
    let knownPixels: Uint8ClampedArray | undefined;
    /** The size of the image being loaded or known */
    let shape: { width: number; height: number } | undefined;
    /** Counts the times the painting was replaced from state: a write or a patch begun before is stale */
    let epoch = 0;
    let writing: Promise<void> = Promise.resolve();
    let pending = 0;
    let loadingAt = -1;
    let disposed = false;

    const report = (error: unknown): void => {
        if (error instanceof RasterError) options.onError(error.error);
    };
    const remember = (image: RasterImage, pixels: Uint8ClampedArray): void => {
        knownHeader = headerKey(image);
        knownBlocks.clear();
        for (const [row, cells] of Object.entries(image.pixels)) for (const [col, value] of Object.entries(cells)) knownBlocks.set(`${row}.${col}`, value);
        knownPixels = pixels;
        shape = { width: image.width, height: image.height };
    };
    const forget = (): void => {
        knownHeader = '';
        knownBlocks.clear();
        knownPixels = undefined;
        shape = undefined;
    };
    /** Whether the image is what the sync last read or wrote: its own write coming back, or no change */
    const isKnown = (image: RasterImage | undefined): boolean => {
        if (image === undefined) return knownHeader === '';
        if (headerKey(image) !== knownHeader) return false;
        for (const [row, cells] of Object.entries(image.pixels)) for (const [col, block] of Object.entries(cells)) if (knownBlocks.get(`${row}.${col}`) !== block) return false;
        return true;
    };
    const held = (): RasterImage | undefined => readRasterImage(options.value(), options.path()).image;

    const load = (): void => {
        if (disposed) return;
        const value = options.value();
        const path = options.path();
        const result = readRasterImage(value, path);
        epoch += 1;
        const at = epoch;
        if (result.image === undefined) {
            //an object with keys that is no image is reported; an empty value is a painting not yet written
            if (isObject(value) && Object.keys(value).length > 0) for (const error of result.errors) options.onError(error);
            forget();
            options.painter()?.reset();
            return;
        }
        const image = result.image;
        shape = { width: image.width, height: image.height };
        loadingAt = at;
        decodeImage(image, options.compressor, path, { onBlockError: (error) => options.onError(error.error) })
            .then(
                (pixels) => {
                    if (disposed || at !== epoch) return;
                    const engine = options.painter();
                    if (engine === undefined) return;
                    engine.load({ width: image.width, height: image.height, data: pixels });
                    //the canvas may round translucent pixels: diff later strokes against what it holds
                    remember(image, engine.pixels()?.data ?? pixels);
                },
                (error: unknown) => {
                    if (disposed || at !== epoch) return;
                    report(error);
                }
            )
            .finally(() => {
                if (loadingAt === at) loadingAt = -1;
                options.onSettled();
            });
    };

    /** Decodes the blocks someone else wrote and patches them into the painting and the known pixels, one by one */
    const patch = (image: RasterImage, engine: SyncPainter): void => {
        const changed: { ref: BlockRef; value: string }[] = [];
        for (const ref of blocksOf(image)) {
            const value = image.pixels[ref.rowKey]?.[ref.colKey] as string;
            if (knownBlocks.get(keyOf(ref)) === value) continue;
            knownBlocks.set(keyOf(ref), value);
            changed.push({ ref, value });
        }
        if (changed.length === 0) return;
        const at = epoch;
        const path = options.path();
        pending += 1;
        void (async () => {
            for (const { ref, value } of changed) {
                let block: Uint8ClampedArray;
                try {
                    block = await decodeBlock(value, ref, image.pixel, options.compressor, path);
                } catch (error) {
                    report(error);
                    block = new Uint8ClampedArray(ref.width * ref.height * 4);
                }
                if (disposed || at !== epoch) return;
                //a newer value of the block (another change, or this field's own write) has taken its place
                if (knownBlocks.get(keyOf(ref)) !== value) continue;
                const shown = engine.patch(ref.x, ref.y, { width: ref.width, height: ref.height, data: block });
                if (shown !== undefined && knownPixels !== undefined) placeBlock(knownPixels, image.width, ref, shown.data);
            }
        })().finally(() => {
            pending -= 1;
            options.onSettled();
        });
    };

    /** Writes the whole painting as a new `rgba8` image, lossy when the image it replaces was */
    const writeWhole = async (now: Uint8ClampedArray, engine: SyncPainter, at: number, block?: number, lossy = false): Promise<void> => {
        const image = await encodeImage(now, engine.width, engine.height, options.compressor, { pixel: 'rgba8', block, lossy, path: options.path() });
        if (disposed || at !== epoch) return;
        remember(image, now);
        options.setImage(image);
        options.onWritten([...knownBlocks.keys()]);
    };

    return {
        load,
        take(): void {
            if (disposed) return;
            const image = held();
            if (isKnown(image)) return;
            if (image !== undefined && knownHeader !== '' && headerKey(image) === knownHeader && loadingAt !== epoch) {
                const engine = options.painter();
                if (engine !== undefined && engine.width === image.width && engine.height === image.height) {
                    patch(image, engine);
                    return;
                }
            }
            load();
        },
        write(engine: SyncPainter): void {
            if (disposed) return;
            //the epoch when the painting changed: a load or reset after it, even before this write starts, makes it stale
            const at = epoch;
            pending += 1;
            writing = writing
                .then(async () => {
                    await engine.idle();
                    if (disposed || at !== epoch) return;
                    const now = engine.pixels()?.data;
                    if (now === undefined) return;
                    const image = held();
                    if (image === undefined) return writeWhole(now, engine, at);
                    //an image this sync has not read (a load is under way or failed) is never written over whole
                    if (headerKey(image) !== knownHeader || image.width !== engine.width || image.height !== engine.height) return undefined;
                    const lossy = isLossyImage(image);
                    if (image.pixel !== 'rgba8' && !encodingCovers(image.pixel, pickPixelEncoding(now))) return writeWhole(now, engine, at, image.block, lossy);
                    const header: RasterHeader = { width: image.width, height: image.height, block: image.block, pixel: image.pixel };
                    const changes = await encodeBlocks(now, header, diffPixels(knownPixels, now, header), options.compressor, options.path(), lossy);
                    if (disposed || at !== epoch || changes.length === 0) return undefined;
                    knownPixels ??= new Uint8ClampedArray(now.length);
                    for (const change of changes) {
                        knownBlocks.set(keyOf(change.ref), change.value);
                        copyBlock(knownPixels, now, header.width, change.ref);
                    }
                    for (const change of changes) options.setBlock(change.path, change.value);
                    options.onWritten(changes.map((change) => keyOf(change.ref)));
                    return undefined;
                })
                .then(
                    () => {
                        if (!disposed) options.onWriteEnd();
                    },
                    (error: unknown) => {
                        if (disposed) return;
                        report(error);
                        options.onWriteEnd(error);
                    }
                )
                .finally(() => {
                    pending -= 1;
                    options.onSettled();
                });
        },
        invalidate(): void {
            epoch += 1;
        },
        size: () => shape,
        get loading(): boolean {
            return loadingAt === epoch;
        },
        get busy(): boolean {
            return pending > 0 || loadingAt === epoch;
        },
        dispose(): void {
            disposed = true;
            epoch += 1;
        }
    };
}
