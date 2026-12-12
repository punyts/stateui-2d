import type { JsonValue } from '@punyts/stateui-app/core';
import { anchorsOf, keyPathOf, obstaclesOf } from '../connect/endpoints.js';
import type { Point } from '../connect/routes/orthogonal.js';
import type { DragValues } from './drag.js';
import { applyMatrix, boundsAt, IDENTITY, invert } from './geometry.js';
import type { Bounds } from './geometry.js';
import { locateShape } from './tree.js';
import type { ShapeTree } from './tree.js';

/**
 * Snapping while a person drags (docs/design/stateui-2d-connectors.md): a shape to the drawing's grid and to the edges
 * and centres of the other shapes, and a connector's loose end to an anchor. Pure: the drag asks, the renderer draws
 * the guides it gets back, and nothing is written until the release.
 */

/** A drawing's `snap` once read */
export interface SnapOptions {
    /** The grid step in drawing units; absent for no grid */
    readonly grid?: number;
    /** True to align with other shapes */
    readonly shapes: boolean;
}

/** How near, in CSS pixels, an edge or centre snaps to another shape's */
export const ALIGN_DISTANCE = 6;

/** How near, in CSS pixels, a connector's dragged end snaps to an anchor */
export const ANCHOR_DISTANCE = 12;

/** A guide line the renderer draws while a drag lasts, in drawing units */
export interface Guide {
    readonly from: Point;
    readonly to: Point;
}

/** A drawing's `snap` value as options, or undefined when it asks for nothing */
export function readSnap(value: JsonValue | undefined): SnapOptions | undefined {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
    const { grid, shapes } = value as Record<string, unknown>;
    const step = typeof grid === 'number' && Number.isFinite(grid) && grid > 0 ? grid : undefined;
    if (step === undefined && shapes !== true) return undefined;
    return { ...(step !== undefined && { grid: step }), shapes: shapes === true };
}

const round = (value: number, step: number): number => Math.round((Math.round(value / step) * step) * 1e6) / 1e6 + 0;

/** The three lines of a box along one axis: its start, centre and end */
const linesOf = (box: Bounds, axis: 'x' | 'y'): number[] => (axis === 'x' ? [box.x, box.x + box.width / 2, box.x + box.width] : [box.y, box.y + box.height / 2, box.y + box.height]);

/**
 * Where a dragged shape snaps. `moved` is the tree with the shape at `path` where the pointer has it and `values` its
 * new `x` and `y`; `threshold` is `ALIGN_DISTANCE` in drawing units. Aligning with another shape's start, centre or end
 * (within the threshold) wins over the grid, axis by axis, and gives a guide through the line; else a grid rounds the
 * value. The move is taken back into the shape's own `x` and `y` through `parent`, its parent's matrix
 */
export function snapMove(
    moved: readonly ShapeTree[],
    path: string,
    values: DragValues,
    snap: SnapOptions,
    threshold: number,
    parent: readonly [number, number, number, number, number, number] = IDENTITY
): { values: DragValues; guides: Guide[] } {
    const result: DragValues = { ...values };
    const guides: Guide[] = [];
    const box = boundsAt(moved, path);
    const aligned = new Set<'x' | 'y'>();
    // The change in drawing units, axis by axis: to an aligned line, else to the grid
    const shift: Record<'x' | 'y', number> = { x: 0, y: 0 };
    if (snap.shapes && box !== undefined) {
        const others = obstaclesOf(moved).filter((each) => each.path !== path && !each.path.startsWith(`${path}.`) && !path.startsWith(`${each.path}.`));
        for (const axis of ['x', 'y'] as const) {
            if (values[axis] === undefined) continue;
            let best: { delta: number; line: number; other: Bounds } | undefined;
            for (const other of others) {
                for (const mine of linesOf(box, axis)) {
                    for (const theirs of linesOf(other.box, axis)) {
                        const delta = theirs - mine;
                        if (Math.abs(delta) <= threshold && (best === undefined || Math.abs(delta) < Math.abs(best.delta))) best = { delta, line: theirs, other: other.box };
                    }
                }
            }
            if (best === undefined) continue;
            shift[axis] = best.delta;
            aligned.add(axis);
            const span = axis === 'x' ? [Math.min(box.y, best.other.y), Math.max(box.y + box.height, best.other.y + best.other.height)] : [Math.min(box.x, best.other.x), Math.max(box.x + box.width, best.other.x + best.other.width)];
            guides.push(axis === 'x' ? { from: [best.line, span[0] as number], to: [best.line, span[1] as number] } : { from: [span[0] as number, best.line], to: [span[1] as number, best.line] });
        }
    }
    // The grid is in drawing units: the shape's position (its own `x` and `y` through the parent) lands on it
    if (snap.grid !== undefined) {
        const own = locateShape(moved, path)?.at(-1)?.properties;
        const ownX = values.x ?? (typeof own?.x === 'number' ? own.x : 0);
        const ownY = values.y ?? (typeof own?.y === 'number' ? own.y : 0);
        const [px, py] = applyMatrix(parent, ownX, ownY);
        if (values.x !== undefined && !aligned.has('x')) shift.x = round(px, snap.grid) - px;
        if (values.y !== undefined && !aligned.has('y')) shift.y = round(py, snap.grid) - py;
    }
    // Its own `x` and `y` change by the shift through the inverse of the parent's linear part
    const inverse = invert(parent) ?? IDENTITY;
    const dx = inverse[0] * shift.x + inverse[2] * shift.y;
    const dy = inverse[1] * shift.x + inverse[3] * shift.y;
    if (result.x !== undefined) result.x = Math.round((result.x + dx) * 1e6) / 1e6 + 0;
    if (result.y !== undefined) result.y = Math.round((result.y + dy) * 1e6) / 1e6 + 0;
    return { values: result, guides };
}

/** An anchor a connector's end may snap to: the shape's key path and the anchor's name ('' for a side of a shape with no anchors) */
export interface AnchorTarget {
    readonly shape: string;
    readonly anchor: string;
    readonly point: Point;
}

/**
 * The anchor nearest `at` within `threshold` (drawing units), of every shape routes go round (`obstaclesOf`), or
 * undefined. A shape with no anchors of its own offers the midpoints of its sides, named `n`, `e`, `s`, `w`
 */
export function nearestAnchor(shapes: readonly ShapeTree[], at: Point, threshold: number): AnchorTarget | undefined {
    let best: AnchorTarget | undefined;
    let bestDistance = threshold;
    for (const obstacle of obstaclesOf(shapes)) {
        const keyPath = keyPathOf(shapes, obstacle.path);
        if (keyPath === undefined) continue;
        for (const anchor of anchorsOf(shapes, obstacle.path).anchors) {
            const distance = Math.hypot(anchor.point[0] - at[0], anchor.point[1] - at[1]);
            if (distance <= bestDistance) {
                bestDistance = distance;
                best = { shape: keyPath, anchor: anchor.name, point: anchor.point };
            }
        }
    }
    return best;
}

/** Guide lines as shapes a renderer draws over the drawing: thin dashed accent lines, their paths under `#guide` */
export function guideShapes(guides: readonly Guide[], width: number): ShapeTree[] {
    return guides.map((guide, index) => ({
        kind: 'line',
        key: `guide${index}`,
        path: `#guide.${index}`,
        properties: { points: [[...guide.from], [...guide.to]], stroke: '{color.accent.base}', strokeWidth: width, dash: [4 * width, 4 * width] },
        children: []
    }));
}
