import { applyMatrix, IDENTITY, localBounds, multiply, transformBounds, transformOf } from '../drawing/geometry.js';
import type { Bounds, Matrix } from '../drawing/geometry.js';
import { locateShape } from '../drawing/tree.js';
import type { ShapeTree } from '../drawing/tree.js';
import type { Point, Side } from './routes/orthogonal.js';

/**
 * Where connectors attach (docs/design/stateui-2d-connectors.md): the shapes a key path names, their anchors in drawing
 * units with the way a line leaves each, and the shapes routes go round. Pure: the tree is read, never changed.
 */

/** A named point of a shape in drawing units, the unit vector a line leaves it along, and the side that vector is nearest */
export interface Anchor {
    readonly name: string;
    readonly point: Point;
    readonly direction: Point;
    readonly side: Side;
}

/** A shape routes go round, by its state path, and its bounds in drawing units */
export interface Obstacle {
    readonly path: string;
    readonly box: Bounds;
}

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The side a direction is nearest: `n` is up (smaller y) */
export function sideOf(direction: Point): Side {
    const [dx, dy] = direction;
    if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? 'e' : 'w';
    return dy >= 0 ? 's' : 'n';
}

/** The unit vector of a side */
export const SIDE_VECTORS: Readonly<Record<Side, Point>> = { n: [0, -1], e: [1, 0], s: [0, 1], w: [-1, 0] };

/** `[x, y]` of two finite numbers, or undefined */
export function pointOf(value: unknown): Point | undefined {
    return Array.isArray(value) && value.length === 2 && finite(value[0]) && finite(value[1]) ? [value[0], value[1]] : undefined;
}

/** The state path of a drawing's `children` map: the path of a top-level shape without its key */
export function childrenPathOf(shapes: readonly ShapeTree[]): string | undefined {
    const first = shapes[0];
    return first === undefined ? undefined : first.path.slice(0, first.path.length - first.key.length - 1);
}

/**
 * The shape a key path names from the top of a drawing: keys joined by dots, a group's `children.` and a repeat's
 * `rows.` optional (`pool.children.task` and `pool.task` name one shape, `nodes.k1` a repeat's copy of record `k1`)
 */
export function findTree(shapes: readonly ShapeTree[], keyPath: string): ShapeTree | undefined {
    let level: readonly ShapeTree[] = shapes;
    let found: ShapeTree | undefined;
    for (const segment of keyPath.split('.')) {
        if (found !== undefined && ((segment === 'children' && found.kind === 'drawGroup') || (segment === 'rows' && found.kind === 'drawRepeat'))) continue;
        found = level.find((shape) => shape.key === segment);
        if (found === undefined) return undefined;
        level = found.children;
    }
    return found;
}

/** The key path of the shape at a state path, from the top of the drawing; undefined when it is not below `children` */
export function keyPathOf(shapes: readonly ShapeTree[], path: string): string | undefined {
    const root = childrenPathOf(shapes);
    return root === undefined || !path.startsWith(`${root}.`) ? undefined : path.slice(root.length + 1);
}

/** The product of the transforms of a chain of shapes, from the top: their own coordinates to drawing units */
export function chainMatrix(chain: readonly ShapeTree[]): Matrix {
    let matrix: Matrix = IDENTITY;
    for (const shape of chain) matrix = multiply(matrix, transformOf(shape));
    return matrix;
}

/** The first group with an `anchors` object, the shape itself or below it, breadth first, with the shapes on the way to it */
export function anchorGroup(shape: ShapeTree): ShapeTree[] | undefined {
    const queue: ShapeTree[][] = [[shape]];
    while (queue.length > 0) {
        const chain = queue.shift() as ShapeTree[];
        const last = chain[chain.length - 1] as ShapeTree;
        if (last.kind !== 'drawGroup') continue;
        if (isObject(last.properties.anchors)) return chain;
        for (const child of last.children) queue.push([...chain, child]);
    }
    return undefined;
}

/** The direction a line leaves an anchor at `[x, y]` of a group's own bounds: out through the side it is nearest */
function nearestSide(x: number, y: number, box: Bounds | undefined): Point {
    if (box === undefined) return [1, 0];
    const distances: [number, Point][] = [
        [Math.abs(y - box.y), [0, -1]],
        [Math.abs(box.x + box.width - x), [1, 0]],
        [Math.abs(box.y + box.height - y), [0, 1]],
        [Math.abs(x - box.x), [-1, 0]]
    ];
    let best = distances[0] as [number, Point];
    for (const entry of distances) if (entry[0] < best[0]) best = entry;
    return best[1];
}

/** A vector through the linear part of a matrix, made unit length; `[1, 0]` when it vanishes */
function turn(matrix: Matrix, [x, y]: Point): Point {
    const tx = matrix[0] * x + matrix[2] * y;
    const ty = matrix[1] * x + matrix[3] * y;
    const length = Math.hypot(tx, ty);
    return length < 1e-9 ? [1, 0] : [tx / length, ty / length];
}

/** The four sides' midpoints of a box in drawing units, as anchors `n`, `e`, `s`, `w` */
export function boxAnchors(box: Bounds): Anchor[] {
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    const points: [Side, Point][] = [
        ['n', [cx, box.y]],
        ['e', [box.x + box.width, cy]],
        ['s', [cx, box.y + box.height]],
        ['w', [box.x, cy]]
    ];
    return points.map(([side, point]) => ({ name: side, point, direction: SIDE_VECTORS[side], side }));
}

/** The bounds in drawing units of the shape at the end of a chain */
export function chainBounds(chain: readonly ShapeTree[]): Bounds | undefined {
    const own = localBounds(chain[chain.length - 1] as ShapeTree);
    return own === undefined ? undefined : transformBounds(chainMatrix(chain), own);
}

/**
 * The anchors of the shape at a state path, in drawing units: those its anchor group names (`anchors` of the shape or of
 * a group below it, such as a diagram shape's `body`, carried by every transform on the way), else the midpoints of the
 * sides of its bounds. `implicit` is true for the second. Empty when the shape is not in the tree or has no bounds
 */
export function anchorsOf(shapes: readonly ShapeTree[], path: string): { anchors: Anchor[]; implicit: boolean; box?: Bounds } {
    const chain = locateShape(shapes, path);
    if (chain === undefined) return { anchors: [], implicit: true };
    const box = chainBounds(chain);
    const shape = chain[chain.length - 1] as ShapeTree;
    const inner = anchorGroup(shape);
    if (inner === undefined) return { anchors: box === undefined ? [] : boxAnchors(box), implicit: true, ...(box && { box }) };
    const matrix = chainMatrix([...chain, ...inner.slice(1)]);
    const group = inner[inner.length - 1] as ShapeTree;
    const own = localBounds(group);
    const anchors: Anchor[] = [];
    for (const [name, value] of Object.entries(group.properties.anchors as Record<string, unknown>)) {
        if (!Array.isArray(value) || (value.length !== 2 && value.length !== 3) || !value.every(finite)) continue;
        const [x, y, angle] = value as number[];
        const local: Point = angle === undefined ? nearestSide(x as number, y as number, own) : [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)];
        const direction = turn(matrix, local);
        anchors.push({ name, point: applyMatrix(matrix, x as number, y as number), direction, side: sideOf(direction) });
    }
    return { anchors, implicit: false, ...(box && { box }) };
}

/** True for a shape that is or holds an anchor group: a diagram shape, which routes go round as one */
const holdsAnchors = (shape: ShapeTree): boolean => anchorGroup(shape) !== undefined;

/**
 * The shapes routes go round, in drawing order: every shape but lines, polylines and connectors, a group that holds
 * anchors as one shape, any other group and a repeat by what they hold. Hidden shapes are left out
 */
export function obstaclesOf(shapes: readonly ShapeTree[]): Obstacle[] {
    const result: Obstacle[] = [];
    const visit = (list: readonly ShapeTree[], matrix: Matrix): void => {
        for (const shape of list) {
            if (shape.properties.hidden === true || shape.kind === 'connector' || shape.kind === 'line' || shape.kind === 'polyline') continue;
            if (shape.kind === 'drawRepeat' || (shape.kind === 'drawGroup' && !holdsAnchors(shape))) {
                visit(shape.children, multiply(matrix, transformOf(shape)));
                continue;
            }
            const own = localBounds(shape);
            if (own !== undefined) result.push({ path: shape.path, box: transformBounds(multiply(matrix, transformOf(shape)), own) });
        }
    };
    visit(shapes, IDENTITY);
    return result;
}
