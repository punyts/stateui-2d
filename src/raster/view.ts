import { blockAt, blockGrid, decodeBlock, readRasterImage } from '@punyts/stateui-app/core';
import type { BlockCompressor, BuildError, RasterImage } from '@punyts/stateui-app/core';

/** The part of a 2D context a raster view paints with */
export interface RasterContext {
    createImageData(width: number, height: number): ImageData;
    putImageData(pixels: ImageData, dx: number, dy: number): void;
    clearRect(x: number, y: number, width: number, height: number): void;
}

/** The canvas a raster view paints on: its bitmap size and its 2D context */
export interface RasterCanvas {
    width: number;
    height: number;
    getContext(kind: '2d'): RasterContext | null;
}

/** What a raster view needs */
export interface RasterViewOptions {
    /** The canvas to paint on, found when a paint begins (the view may stamp it late) */
    readonly canvas: () => RasterCanvas | undefined;
    /** The block compressor (the browser's `streamCompressor`) */
    readonly compressor: BlockCompressor;
    /** Runs a callback on the next animation frame */
    readonly frame: (callback: () => void) => void;
    /** The state path of the image, for the errors (read when it is needed: a link may be made after the view) */
    readonly path: () => string;
    /** Called with each problem of the image or of a block (catalog errors: paths and names, never pixels) */
    readonly onError: (error: BuildError) => void;
}

/** Shows a raster image on a canvas, painting the blocks that changed since it last painted, one row per frame */
export interface RasterView {
    /** Takes the image's value now; a value that is no raster image clears the view and is reported */
    show(value: unknown): void;
    /** Forgets the image without a report (the property holds none) */
    clear(): void;
    /** Resolves when every row waiting to be painted is painted */
    idle(): Promise<void>;
    /** The blocks painted, as `r<row>.c<col>` to the value painted there */
    readonly painted: ReadonlyMap<string, string>;
    dispose(): void;
}

const headerKey = (image: RasterImage): string => `${image.width}x${image.height}/${image.block}/${image.pixel}`;

/**
 * Makes a raster view. `show` reads the image (`readRasterImage`); a new size, block side or encoding sizes the
 * canvas's bitmap from `width` and `height` (attributes, never layout) and paints every block again, otherwise only the
 * blocks whose value differs from the one painted. Rows are painted top to bottom, one per animation frame: the row's
 * blocks are decoded, then written with `putImageData` on the next frame, so the picture fills in as it arrives. A
 * block that does not decode is reported once, until its value changes, and left as it was
 */
export function createRasterView(options: RasterViewOptions): RasterView {
    const painted = new Map<string, string>();
    const waiting = new Set<number>();
    let image: RasterImage | undefined;
    let header = '';
    let generation = 0;
    let running = false;
    let disposed = false;
    let idlers: (() => void)[] = [];
    /** The problems reported, each with the block and the value it was about (none: the image as a whole) */
    const reported = new Map<string, { block?: string; value?: string }>();

    const report = (error: BuildError, block?: string, value?: string): void => {
        const key = `${error.code} ${error.statePath ?? ''}`;
        if (reported.has(key)) return;
        reported.set(key, { block, value });
        options.onError(error);
    };
    const wake = (): void => {
        const callbacks = idlers;
        idlers = [];
        for (const callback of callbacks) callback();
    };
    const nextFrame = (): Promise<void> => new Promise((resolve) => options.frame(resolve));

    /** Paints the waiting rows in order, one per frame, until none waits or the image's header changes */
    const pump = async (): Promise<void> => {
        if (running) return;
        running = true;
        let stalled = false;
        try {
            while (!disposed && waiting.size > 0 && image !== undefined) {
                const current = image;
                const at = generation;
                const row = Math.min(...waiting);
                waiting.delete(row);
                const { cols } = blockGrid(current);
                const jobs: Promise<{ key: string; value: string; x: number; y: number; width: number; height: number; pixels: Uint8ClampedArray } | undefined>[] = [];
                for (let col = 0; col < cols; col += 1) {
                    const ref = blockAt(current, row, col);
                    const key = `${ref.rowKey}.${ref.colKey}`;
                    const value = current.pixels[ref.rowKey]?.[ref.colKey];
                    if (value === undefined || painted.get(key) === value) continue;
                    jobs.push(
                        decodeBlock(value, ref, current.pixel, options.compressor, options.path()).then(
                            (pixels) => ({ key, value, x: ref.x, y: ref.y, width: ref.width, height: ref.height, pixels }),
                            (error: unknown) => {
                                const found = (error as { error?: BuildError }).error;
                                if (found !== undefined) report(found, key, value);
                                return undefined;
                            }
                        )
                    );
                }
                const blocks = await Promise.all(jobs);
                await nextFrame();
                if (disposed || at !== generation) continue;
                const canvas = options.canvas();
                if (canvas === undefined) {
                    //no canvas yet: the row waits for the next show
                    waiting.add(row);
                    stalled = true;
                    break;
                }
                if (canvas.width !== current.width || canvas.height !== current.height) {
                    //the canvas was stamped after the header was read: size it, and paint every row on it again
                    canvas.width = current.width;
                    canvas.height = current.height;
                    painted.clear();
                    for (let each = 0; each < blockGrid(current).rows; each += 1) waiting.add(each);
                    continue;
                }
                const context = canvas.getContext('2d');
                if (context === null) continue;
                for (const block of blocks) {
                    if (block === undefined) continue;
                    const data = context.createImageData(block.width, block.height);
                    data.data.set(block.pixels);
                    context.putImageData(data, block.x, block.y);
                    painted.set(block.key, block.value);
                }
            }
        } finally {
            running = false;
            if (waiting.size === 0 || disposed || image === undefined || stalled) wake();
            else void pump();
        }
    };

    /** Drops the image: nothing waits, nothing counts as painted */
    const forget = (): void => {
        image = undefined;
        header = '';
        generation += 1;
        waiting.clear();
        painted.clear();
        wake();
    };

    return {
        painted,
        clear(): void {
            forget();
            reported.clear();
        },
        show(value: unknown): void {
            if (disposed) return;
            const read = readRasterImage(value, options.path());
            if (read.image === undefined) {
                for (const error of read.errors) report(error);
                forget();
                return;
            }
            const next = read.image;
            //a problem of the image is over once it reads; a block's is over once the block holds another value
            for (const [key, about] of reported) {
                if (about.block === undefined) reported.delete(key);
                else {
                    const [row, col] = about.block.split('.') as [string, string];
                    if (next.pixels[row]?.[col] !== about.value) reported.delete(key);
                }
            }
            image = next;
            if (headerKey(next) !== header) {
                header = headerKey(next);
                generation += 1;
                painted.clear();
                waiting.clear();
                const canvas = options.canvas();
                if (canvas !== undefined) {
                    if (canvas.width !== next.width) canvas.width = next.width;
                    if (canvas.height !== next.height) canvas.height = next.height;
                    canvas.getContext('2d')?.clearRect(0, 0, next.width, next.height);
                }
            }
            const { rows, cols } = blockGrid(next);
            for (let row = 0; row < rows; row += 1) {
                const cells = next.pixels[`r${row}`];
                for (let col = 0; col < cols; col += 1) {
                    if (painted.get(`r${row}.c${col}`) !== cells?.[`c${col}`]) {
                        waiting.add(row);
                        break;
                    }
                }
            }
            void pump();
        },
        idle(): Promise<void> {
            if (!running && waiting.size === 0) return Promise.resolve();
            return new Promise((resolve) => idlers.push(resolve));
        },
        dispose(): void {
            disposed = true;
            waiting.clear();
            wake();
        }
    };
}
