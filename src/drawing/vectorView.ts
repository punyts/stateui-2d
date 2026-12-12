import { isVectorImage } from '@punyts/stateui-app/core';
import type { JsonValue } from '@punyts/stateui-app/core';
import type { Fit } from './geometry.js';
import { createDrawingRenderer } from './render.js';
import type { DrawingIssue, DrawingRenderer } from './render.js';
import './svgRenderer.js';
import { readShapeTree, shapeProperties } from './tree.js';
import type { ShapeKind, ShapeTree, UnknownShape } from './tree.js';

/**
 * A vector image (`{ viewBox, children }` of shape nodes, the form `convertSvg` of `@punyts/stateui-app/core` gives)
 * shown where an image source is: `image.vector` and `avatar.vector` (stage 3 of the media design). It feeds the SVG
 * renderer of the drawing model as the `drawing` component does, from a property of the host that holds the image,
 * usually through a link. It never writes to the store, and no shape is interactive: the picture is one image.
 */

/** What a vector view needs */
export interface VectorViewOptions {
    /** The element the renderer adds its `svg` to, found when a draw begins (the view may stamp it late) */
    readonly surface: () => Element | undefined;
    /** Reads a state path, links followed (the store's `get`) */
    readonly read: (path: string) => JsonValue | undefined;
    /** The state path of the property that holds the image (`$.app.children.logo.vector`) */
    readonly path: string;
    /** How the image's `viewBox` fills the surface */
    readonly fit: () => Fit;
    /** Hears each problem of a shape or a colour once; the host reports it */
    readonly onIssue: (issue: DrawingIssue) => void;
}

export interface VectorView {
    /** Draws the image the property holds now; a value that is no vector image clears the view */
    show(): void;
    /** Resolves once the last draw is on screen */
    drawn(): Promise<void>;
    dispose(): void;
}

/** True when the value has the form of a vector image (`isVectorImage`) with at least one shape */
export const hasVectorImage = (value: unknown): boolean => isVectorImage(value) && Object.keys(value.children).length > 0;

/** The shape kinds a vector image holds: what `convertSvg` gives, the kinds `validateVectorImages` accepts */
export const VECTOR_SHAPE_KINDS: readonly ShapeKind[] = ['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'drawText', 'drawGroup'];

/** Properties a vector image's shapes never act on: the picture is one image, with no hits, drags or animations */
const INERT = new Set(['interactive', 'draggable', 'animate']);

/**
 * The shapes of a vector image: only the nine vector shape kinds (in groups and clips too), each without
 * `interactive`, `draggable` and `animate`. A shape of another kind (`drawImage`, `drawRepeat`) is left out with
 * what is below it and listed in `unknown`, as a node that is no 2D shape is.
 */
export function vectorShapes(shapes: readonly ShapeTree[]): { shapes: ShapeTree[]; unknown: UnknownShape[] } {
    const unknown: UnknownShape[] = [];
    const keep = (shape: ShapeTree): ShapeTree | undefined => {
        if (!VECTOR_SHAPE_KINDS.includes(shape.kind)) {
            unknown.push({ path: shape.path, component: shape.kind });
            return undefined;
        }
        const properties = Object.fromEntries(Object.entries(shape.properties).filter(([name]) => !INERT.has(name)));
        const children = shape.children.map(keep).filter((child): child is ShapeTree => child !== undefined);
        const clip = shape.clip === undefined ? undefined : keep(shape.clip);
        const { row: _row, clip: _clip, ...rest } = shape;
        return { ...rest, properties, children, ...(clip === undefined ? {} : { clip }) };
    };
    return { shapes: shapes.map(keep).filter((shape): shape is ShapeTree => shape !== undefined), unknown };
}

export function createVectorView(options: VectorViewOptions): VectorView {
    let renderer: DrawingRenderer | undefined;
    let target: Element | undefined;
    let disposed = false;
    const reported = new Set<string>();
    const childrenPath = `${options.path}.children`;

    const ensure = (): DrawingRenderer | undefined => {
        const surface = options.surface();
        if (surface === undefined) return undefined;
        if (renderer !== undefined && target === surface) return renderer;
        renderer?.dispose();
        target = surface;
        renderer = createDrawingRenderer(surface, {
            renderer: 'svg',
            path: options.path,
            reducedMotion: () => true,
            readProperty: (name) => (name === 'viewBox' ? options.read(`${options.path}.viewBox`) : name === 'fit' ? options.fit() : undefined),
            onEvent: () => undefined,
            onIssue: options.onIssue
        });
        return renderer;
    };

    return {
        show(): void {
            if (disposed) return;
            const value = options.read(options.path);
            if (!isVectorImage(value)) {
                renderer?.update([]);
                return;
            }
            const drawing = ensure();
            if (drawing === undefined) return;
            const read = readShapeTree(options.read(childrenPath), childrenPath, { read: options.read, properties: shapeProperties });
            const { shapes, unknown } = vectorShapes(read.shapes);
            for (const node of [...read.unknown, ...unknown]) {
                const key = `${node.path}|${node.component}`;
                if (reported.has(key)) continue;
                reported.add(key);
                const what = node.component === '' ? 'it is not a node' : `component "${node.component}" is not a vector shape`;
                options.onIssue({ code: 'SUI-RUN-DRAW', path: node.path, reason: `${what}, so it is not drawn` });
            }
            drawing.update(shapes);
        },
        drawn(): Promise<void> {
            return renderer?.drawn() ?? Promise.resolve();
        },
        dispose(): void {
            disposed = true;
            renderer?.dispose();
            renderer = undefined;
            target = undefined;
        }
    };
}
