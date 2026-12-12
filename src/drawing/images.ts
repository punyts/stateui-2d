import { IMAGE_FILE_TYPES, decodeImage, isMediaRecord, mediaErrorCode, mediaIdentity, readRasterImage } from '@punyts/stateui-app/core';
import type { BlockCompressor, JsonValue, RasterImage, ReadStoredMedia, StoredMedia } from '@punyts/stateui-app/core';
import { fitViewBox } from './geometry.js';
import type { Bounds, Fit } from './geometry.js';
import { Unusable } from './shapeReader.js';

/**
 * The pictures of `drawImage` (G1.9b of the graphics epic 1, moved to raster images in stage 1 of the media design):
 * what a picture is, how each renderer loads it, and where a picture lies in its box. A picture is a raster image in
 * state (`raster`, usually linked), decoded with the image codec of `@punyts/stateui-app/core`, or the media record of
 * a png, jpeg, gif or webp file (`src`), read through the host by the state path that holds it (`readMedia`, the
 * feeder's `readFile`, which resolves the path's links). `data:` URLs are refused: a small picture is raster state. The runtime frame's policy has
 * `img-src data:` and no `blob:` and no network, so the SVG renderer shows a picture as a `data:` URL it builds (a PNG
 * of the raster's pixels, or the file's bytes), and the canvas renderer draws the decoded `ImageBitmap`
 */

/** Where a picture comes from: a raster image of state (a copy, keyed by the shape's path and its blocks), or a stored record by the state path of its record, keyed by that path and the record's identity */
export type ImageSource =
    | { readonly kind: 'raster'; readonly key: string; readonly path: string; readonly image: RasterImage }
    | { readonly kind: 'file'; readonly key: string; readonly path: string; readonly type: string };

/** The reason a `src` is refused with (`SUI-RUN-DRAW`); the document check refuses the same values as `SUI-STATE-INVALID` */
const NOT_A_PICTURE = 'property "src" is not the media record of a png, jpeg, gif or webp file';

/** The reason a `raster` is refused with (`SUI-RUN-DRAW`) */
const NOT_A_RASTER = 'property "raster" is not a raster image';

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A plain copy of a raster image, so a load decodes the blocks its key was made from */
function copyRaster(image: RasterImage): RasterImage {
    const pixels: Record<string, Record<string, string>> = {};
    for (const [row, cells] of Object.entries(image.pixels)) pixels[row] = { ...cells };
    return { width: image.width, height: image.height, block: image.block, pixel: image.pixel, pixels };
}

/** True when two raster images have the same header and the same block strings */
function sameRaster(held: RasterImage, image: RasterImage): boolean {
    if (held.width !== image.width || held.height !== image.height || held.block !== image.block || held.pixel !== image.pixel) return false;
    const rows = Object.keys(image.pixels);
    if (rows.length !== Object.keys(held.pixels).length) return false;
    for (const row of rows) {
        const cells = image.pixels[row]!;
        const kept = held.pixels[row];
        if (kept === undefined) return false;
        const cols = Object.keys(cells);
        if (cols.length !== Object.keys(kept).length) return false;
        for (const col of cols) if (kept[col] !== cells[col]) return false;
    }
    return true;
}

/** Counts the raster sources made, so each new copy of a raster has a key no other has had */
let rasterVersion = 0;

type RasterSource = Extract<ImageSource, { kind: 'raster' }>;

function newRasterSource(path: string, image: RasterImage): RasterSource {
    const copy = copyRaster(image);
    rasterVersion += 1;
    const header = `${copy.width}x${copy.height}/${copy.block}/${copy.pixel}`;
    return { kind: 'raster', key: `raster:${path}:${header}:${rasterVersion.toString(36)}`, path: `${path}.raster`, image: copy };
}

/**
 * The raster sources of one renderer, by shape path. A source is kept while the raster has the same header and the
 * same block strings (compared, never hashed, so two rasters never share a key) and is not copied again; a changed
 * block, written in place through a link or as a new value, gives a new source with a new key, which the loader decodes
 * again. A renderer sweeps it with its loader, letting go of the shapes gone
 */
export class RasterSources {
    private readonly held = new Map<string, RasterSource>();
    private used = new Set<string>();

    /** The source of the raster `image` of the shape at `path` */
    of(path: string, image: RasterImage): RasterSource {
        this.used.add(path);
        const known = this.held.get(path);
        if (known !== undefined && sameRaster(known.image, image)) return known;
        const source = newRasterSource(path, image);
        this.held.set(path, source);
        return source;
    }

    /** Lets go of the sources no shape asked for since the last sweep */
    sweep(): void {
        for (const path of [...this.held.keys()]) if (!this.used.has(path)) this.held.delete(path);
        this.used = new Set();
    }
}

/**
 * The source of a `drawImage`: its `raster` when that holds an object with keys (`{}`, a link to nothing yet, is
 * unset), else its `src`; undefined when neither is set. `path` is the shape's state path, for the raster's key and
 * errors; `rasters` holds the renderer's raster sources, so an unchanged raster keeps its key (without it each call
 * gives a new key). Throws `Unusable` for any other value: a `raster` that is no raster image (`readRasterImage`), a
 * `src` that is a `data:` URL or any other text, or a file of another type (an SVG among them)
 */
export function imageSourceOf(src: JsonValue | undefined, raster?: JsonValue, path = '$', rasters?: RasterSources): ImageSource | undefined {
    if (isObject(raster) && Object.keys(raster).length > 0) {
        const read = readRasterImage(raster, `${path}.raster`);
        if (read.image === undefined) throw new Unusable(NOT_A_RASTER);
        return rasters === undefined ? newRasterSource(path, read.image) : rasters.of(path, read.image);
    }
    if (src === undefined || src === null || src === '') return undefined;
    if (isMediaRecord(src) && IMAGE_FILE_TYPES.includes(src.type)) return { kind: 'file', key: `file:${path}.src#${mediaIdentity(src)}`, path: `${path}.src`, type: src.type };
    throw new Unusable(NOT_A_PICTURE);
}

/** The RGBA pixels of a raster source (`decodeImage`); rejects with `{ reason: 'not_an_image' }` when a block does not decode */
export async function rasterPixels(source: Extract<ImageSource, { kind: 'raster' }>, compressor: BlockCompressor): Promise<Uint8ClampedArray> {
    try {
        return await decodeImage(source.image, compressor, source.path);
    } catch {
        throw { reason: 'not_an_image' };
    }
}

/** Where a picture of `width` by `height` pixels is drawn in its box by `fit`, and whether it must be cut to the box (`cover`) */
export interface PlacedImage extends Bounds {
    readonly clip: boolean;
}

/**
 * Places a picture in a `drawImage`'s box as SVG's `preserveAspectRatio` does (`contain` is `xMidYMid meet`, `cover`
 * `xMidYMid slice`, `stretch` `none`), for the canvas renderer
 */
export function placeImage(fit: Fit, imageWidth: number, imageHeight: number, box: Bounds): PlacedImage {
    if (!(imageWidth > 0) || !(imageHeight > 0) || !(box.width > 0) || !(box.height > 0)) return { x: box.x, y: box.y, width: 0, height: 0, clip: false };
    const view = fitViewBox({ x: 0, y: 0, width: imageWidth, height: imageHeight }, box.width, box.height, fit);
    return { x: box.x + view.offsetX, y: box.y + view.offsetY, width: imageWidth * view.scaleX, height: imageHeight * view.scaleY, clip: fit === 'cover' };
}

/** What the loader knows of a source: still loading, loaded, or failed with a reason (`not_found`, `not_an_image`, …) */
export type ImageState<T> = { readonly status: 'pending' } | { readonly status: 'ready'; readonly value: T } | { readonly status: 'failed'; readonly reason: string };

export interface ImageLoaderOptions<T> {
    /** Loads a source; rejects with `{ reason }` */
    load(source: ImageSource, signal: AbortSignal): Promise<T>;
    /** Lets go of a loaded value that is no longer used (closes a bitmap) */
    release?(value: T): void;
    /** Called once a load has ended, loaded or failed, so the renderer draws again */
    onSettled(): void;
}

/** One cache of loaded pictures per renderer, by source */
export interface ImageLoader<T> {
    /** The state of a source, starting its load when it is new; marks it used until the next `sweep` */
    use(source: ImageSource): ImageState<T>;
    /** Drops (aborts or releases) the sources not used since the last sweep; a renderer sweeps after each update */
    sweep(): void;
    /** Resolves once no load is under way (the renderer then draws what loaded) */
    settled(): Promise<void>;
    dispose(): void;
}

interface Entry<T> {
    state: ImageState<T>;
    readonly abort: AbortController;
    readonly done: Promise<void>;
}

const reasonOf = (error: unknown): string => {
    const reason = typeof error === 'object' && error !== null ? (error as { reason?: unknown }).reason : undefined;
    return typeof reason === 'string' && reason !== '' ? reason : 'internal';
};

export function createImageLoader<T>(options: ImageLoaderOptions<T>): ImageLoader<T> {
    const entries = new Map<string, Entry<T>>();
    let used = new Set<string>();
    let disposed = false;

    const drop = (key: string): void => {
        const entry = entries.get(key);
        if (entry === undefined) return;
        entries.delete(key);
        entry.abort.abort();
        if (entry.state.status === 'ready') options.release?.(entry.state.value);
    };

    return {
        use(source: ImageSource): ImageState<T> {
            used.add(source.key);
            const known = entries.get(source.key);
            if (known !== undefined) return known.state;
            if (disposed) return { status: 'pending' };
            const abort = new AbortController();
            const entry: Entry<T> = {
                state: { status: 'pending' },
                abort,
                done: Promise.resolve()
                    .then(() => options.load(source, abort.signal))
                    .then(
                        (value) => {
                            if (abort.signal.aborted) {
                                options.release?.(value);
                                return;
                            }
                            entry.state = { status: 'ready', value };
                            options.onSettled();
                        },
                        (error: unknown) => {
                            if (abort.signal.aborted) return;
                            entry.state = { status: 'failed', reason: reasonOf(error) };
                            options.onSettled();
                        }
                    )
            };
            entries.set(source.key, entry);
            return entry.state;
        },
        sweep(): void {
            for (const key of [...entries.keys()]) if (!used.has(key)) drop(key);
            used = new Set();
        },
        async settled(): Promise<void> {
            for (;;) {
                const pending = [...entries.values()].filter((entry) => entry.state.status === 'pending' && !entry.abort.signal.aborted);
                if (pending.length === 0 || disposed) return;
                await Promise.all(pending.map((entry) => entry.done));
            }
        },
        dispose(): void {
            disposed = true;
            for (const key of [...entries.keys()]) drop(key);
            used = new Set();
        }
    };
}

/** A canvas of the raster's size holding its pixels */
async function rasterCanvas(document: Document, source: Extract<ImageSource, { kind: 'raster' }>, compressor: BlockCompressor | undefined): Promise<HTMLCanvasElement> {
    if (compressor === undefined) throw { reason: 'internal' };
    const pixels = await rasterPixels(source, compressor);
    const canvas = document.createElement('canvas');
    canvas.width = source.image.width;
    canvas.height = source.image.height;
    const context = canvas.getContext('2d');
    if (context === null) throw { reason: 'internal' };
    const data = context.createImageData(source.image.width, source.image.height);
    data.data.set(pixels);
    context.putImageData(data, 0, 0);
    return canvas;
}

/** Decodes a picture through an `img` (allowed by `img-src data:`); rejects with `{ reason: 'not_an_image' }` */
function decodeUrl(document: Document, url: string): Promise<HTMLImageElement> {
    const image = document.createElement('img');
    image.src = url;
    return image.decode().then(
        () => image,
        () => {
            throw { reason: 'not_an_image' };
        }
    );
}

/** The bytes of a stored picture as a `data:` URL of its type; rejects with `{ reason }` */
function dataUrlOf(document: Document, stored: StoredMedia): Promise<string> {
    const type = stored.record.type.split(';')[0]?.trim().toLowerCase() ?? '';
    if (!IMAGE_FILE_TYPES.includes(type)) return Promise.reject({ reason: 'unsupported_type' });
    const view = document.defaultView;
    if (view === null) return Promise.reject({ reason: 'internal' });
    return new Promise((resolve, reject) => {
        const reader = new view.FileReader();
        reader.onload = () => (typeof reader.result === 'string' ? resolve(reader.result) : reject({ reason: 'internal' }));
        reader.onerror = () => reject({ reason: 'internal' });
        reader.readAsDataURL(new Blob([stored.data], { type }));
    });
}

/** A source's file read with `readFile`; with none (a feeder that reads no files) it is `offline`, as an unanswered read */
function readOf(readFile: ReadStoredMedia | undefined): ReadStoredMedia {
    return readFile ?? (() => Promise.reject({ code: 'offline' }));
}

/**
 * The SVG renderer's load: a `data:` URL for the `image` element's `href`, a PNG of the raster's pixels or one built
 * from the file's bytes. Without a `compressor` a raster is not loaded (`internal`). Either is decoded once before it is used, so a picture that does not decode is reported (`not_an_image`) and
 * the drawing is not ready before its pictures are
 */
export function loadImageUrl(document: Document, readFile: ReadStoredMedia | undefined, compressor?: BlockCompressor): (source: ImageSource, signal: AbortSignal) => Promise<string> {
    const read = readOf(readFile);
    return async (source, signal) => {
        let url: string;
        if (source.kind === 'raster') url = (await rasterCanvas(document, source, compressor)).toDataURL('image/png');
        else {
            const stored = await read(source.path, signal).catch((error: unknown) => {
                throw { reason: mediaErrorCode(error) };
            });
            url = await dataUrlOf(document, stored);
        }
        await decodeUrl(document, url);
        return url;
    };
}

/** The canvas renderer's load: the decoded `ImageBitmap` of a file's bytes, or of a raster's pixels */
export function loadImageBitmap(document: Document, readFile: ReadStoredMedia | undefined, compressor?: BlockCompressor): (source: ImageSource, signal: AbortSignal) => Promise<ImageBitmap> {
    const read = readOf(readFile);
    return async (source, signal) => {
        if (source.kind === 'file') return readImageBitmap(read, source.path, signal);
        const canvas = await rasterCanvas(document, source, compressor);
        return createImageBitmap(canvas).catch(() => {
            throw { reason: 'not_an_image' };
        });
    };
}

/**
 * Reads a stored picture and decodes it to an `ImageBitmap` (`createImageBitmap` on a `Blob`, which the frame's
 * `img-src` does not govern). Rejects with `{ reason }`: the read's code (`mediaErrorCode`), or `not_an_image` when the
 * bytes do not decode
 */
export function readImageBitmap(read: ReadStoredMedia, path: string, signal: AbortSignal): Promise<ImageBitmap> {
    return read(path, signal).then(
        ({ record, data }) =>
            createImageBitmap(new Blob([data], { type: record.type })).catch(() => {
                throw { reason: 'not_an_image' };
            }),
        (error: unknown) => {
            throw { reason: mediaErrorCode(error) };
        }
    );
}
