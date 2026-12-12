/**
 * Orthogonal connector routes: `createOrthogonalRouter` finds the shortest route with fewest bends around boxes over an
 * orthogonal visibility graph, `elbow` is the fallback without obstacle checks, and `nudge` spreads routes that share a
 * line. Every route is a list of points whose segments are each horizontal or vertical. Pure and deterministic
 */

/** A point as x, y */
export type Point = readonly [number, number];

/** The side of a shape an end sits on: n is up (smaller y), e is +x */
export type Side = 'n' | 'e' | 's' | 'w';

/** A box to keep clear of, by its top-left corner and size */
export interface Box {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
}

/** One end of a route: where it touches its shape and the side of the shape that point is on */
export interface RouteEnd {
    readonly point: Point;
    readonly side: Side;
}

export interface OrthogonalOptions {
    /** How far a route keeps from obstacles and how long it leaves an end along its side; default 12 */
    readonly margin?: number;
    /** The cost of one bend in drawing units; default 24 */
    readonly bendPenalty?: number;
}

export interface OrthogonalRouter {
    /**
     * The route from `from.point` to `to.point`, both included, with collinear points merged; it leaves `from` along
     * its side and reaches `to` coming in against `to`'s side, passing through `waypoints` in order; obstacles whose
     * index is in `passable` are ignored. Undefined when no route exists
     */
    route(from: RouteEnd, to: RouteEnd, passable: ReadonlySet<number>, waypoints?: readonly Point[]): Point[] | undefined;
}

/** Headings in the order n, e, s, w */
const DX = [0, 1, 0, -1];
const DY = [-1, 0, 1, 0];
const HEADING: Record<Side, number> = { n: 0, e: 1, s: 2, w: 3 };

function stub(end: RouteEnd, margin: number): Point {
    const heading = HEADING[end.side];
    return [end.point[0] + DX[heading] * margin, end.point[1] + DY[heading] * margin];
}

/** Drops repeated points and points that lie on the straight segment between their neighbours */
function merge(points: readonly Point[]): Point[] {
    const unique: Point[] = [];
    for (const point of points) {
        const last = unique[unique.length - 1];
        if (last === undefined || last[0] !== point[0] || last[1] !== point[1]) unique.push(point);
    }
    const result: Point[] = [];
    for (const point of unique) {
        while (result.length >= 2) {
            const a = result[result.length - 2];
            const b = result[result.length - 1];
            const between =
                (a[0] === b[0] && b[0] === point[0] && (b[1] - a[1]) * (point[1] - b[1]) > 0) ||
                (a[1] === b[1] && b[1] === point[1] && (b[0] - a[0]) * (point[0] - b[0]) > 0);
            if (!between) break;
            result.pop();
        }
        result.push(point);
    }
    return result;
}

/** The first index whose value is at least `value` */
function lowerBound(values: readonly number[], value: number): number {
    let low = 0;
    let high = values.length;
    while (low < high) {
        const middle = (low + high) >> 1;
        if (values[middle] < value) low = middle + 1;
        else high = middle;
    }
    return low;
}

/** The first index whose value is greater than `value` */
function upperBound(values: readonly number[], value: number): number {
    let low = 0;
    let high = values.length;
    while (low < high) {
        const middle = (low + high) >> 1;
        if (values[middle] <= value) low = middle + 1;
        else high = middle;
    }
    return low;
}

function sortedUnique(values: Iterable<number>): number[] {
    return [...new Set(values)].filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
}

/** A binary min-heap of states keyed by cost, ties broken by insertion order */
class Heap {
    private readonly keys: number[] = [];
    private readonly orders: number[] = [];
    private readonly values: number[] = [];
    private counter = 0;

    get size(): number {
        return this.values.length;
    }

    private less(a: number, b: number): boolean {
        return this.keys[a] < this.keys[b] || (this.keys[a] === this.keys[b] && this.orders[a] < this.orders[b]);
    }

    private swap(a: number, b: number): void {
        [this.keys[a], this.keys[b]] = [this.keys[b], this.keys[a]];
        [this.orders[a], this.orders[b]] = [this.orders[b], this.orders[a]];
        [this.values[a], this.values[b]] = [this.values[b], this.values[a]];
    }

    push(key: number, value: number): void {
        this.keys.push(key);
        this.orders.push(this.counter++);
        this.values.push(value);
        let at = this.values.length - 1;
        while (at > 0) {
            const parent = (at - 1) >> 1;
            if (!this.less(at, parent)) break;
            this.swap(at, parent);
            at = parent;
        }
    }

    /** Removes the smallest entry and gives its value */
    pop(): number {
        const top = this.values[0];
        const last = this.values.length - 1;
        this.swap(0, last);
        this.keys.pop();
        this.orders.pop();
        this.values.pop();
        let at = 0;
        for (;;) {
            const left = 2 * at + 1;
            const right = left + 1;
            let smallest = at;
            if (left < this.values.length && this.less(left, smallest)) smallest = left;
            if (right < this.values.length && this.less(right, smallest)) smallest = right;
            if (smallest === at) break;
            this.swap(at, smallest);
            at = smallest;
        }
        return top;
    }
}

/** The visibility grid of one route: candidate lines, and which edges between neighbouring crossings are blocked */
interface Grid {
    readonly xs: readonly number[];
    readonly ys: readonly number[];
    /** Edge from (i, j) to (i + 1, j), at j * xs.length + i */
    readonly horizontal: Uint8Array;
    /** Edge from (i, j) to (i, j + 1), at j * xs.length + i */
    readonly vertical: Uint8Array;
}

/**
 * Creates a router over fixed obstacles. The candidate lines of the obstacles are found once; each route adds the
 * lines through its stubs and waypoints and searches the grid of their crossings for the cheapest path, counting
 * length plus `bendPenalty` per bend
 */
export function createOrthogonalRouter(obstacles: readonly Box[], options: OrthogonalOptions = {}): OrthogonalRouter {
    const margin = options.margin ?? 12;
    const bendPenalty = options.bendPenalty ?? 24;
    const boxes = obstacles.map((box) => ({ left: box.x, top: box.y, right: box.x + box.width, bottom: box.y + box.height }));
    const baseXs = boxes.flatMap((box) => [box.left - margin, box.right + margin]);
    const baseYs = boxes.flatMap((box) => [box.top - margin, box.bottom + margin]);

    const inside = (point: Point, passable: ReadonlySet<number>): boolean =>
        boxes.some(
            (box, at) =>
                !passable.has(at) && point[0] > box.left && point[0] < box.right && point[1] > box.top && point[1] < box.bottom
        );

    const gridOf = (extra: readonly Point[], passable: ReadonlySet<number>): Grid => {
        const xs = sortedUnique([...baseXs, ...extra.map((point) => point[0])]);
        const ys = sortedUnique([...baseYs, ...extra.map((point) => point[1])]);
        const width = xs.length;
        const horizontal = new Uint8Array(width * ys.length);
        const vertical = new Uint8Array(width * ys.length);
        boxes.forEach((box, at) => {
            if (passable.has(at) || !(box.right > box.left) || !(box.bottom > box.top)) return;
            const xIn = [upperBound(xs, box.left), lowerBound(xs, box.right) - 1];
            const yIn = [upperBound(ys, box.top), lowerBound(ys, box.bottom) - 1];
            const xEdges = [Math.max(0, xIn[0] - 1), Math.min(width - 2, xIn[1])];
            const yEdges = [Math.max(0, yIn[0] - 1), Math.min(ys.length - 2, yIn[1])];
            for (let j = yIn[0]; j <= yIn[1]; j++) {
                for (let i = xEdges[0]; i <= xEdges[1]; i++) horizontal[j * width + i] = 1;
            }
            for (let i = xIn[0]; i <= xIn[1]; i++) {
                for (let j = yEdges[0]; j <= yEdges[1]; j++) vertical[j * width + i] = 1;
            }
        });
        return { xs, ys, horizontal, vertical };
    };

    /**
     * The cheapest path over the grid from a node with a heading to a goal node, as nodes; `arrive` is the heading it
     * must end with (a turn into it is paid at the goal), or -1 for any
     */
    const search = (
        grid: Grid,
        start: number,
        heading: number,
        goal: number,
        arrive: number
    ): { nodes: number[]; heading: number } | undefined => {
        const width = grid.xs.length;
        const count = width * grid.ys.length;
        const terminal = count * 4;
        const cost = new Float64Array(terminal + 1).fill(Infinity);
        const parent = new Int32Array(terminal + 1).fill(-1);
        const done = new Uint8Array(terminal + 1);
        const gx = grid.xs[goal % width];
        const gy = grid.ys[Math.floor(goal / width)];
        const estimate = (node: number): number =>
            Math.abs(grid.xs[node % width] - gx) + Math.abs(grid.ys[Math.floor(node / width)] - gy);
        const heap = new Heap();
        const first = start * 4 + heading;
        cost[first] = 0;
        heap.push(estimate(start), first);
        while (heap.size > 0) {
            const state = heap.pop();
            if (done[state] === 1) continue;
            done[state] = 1;
            if (state === terminal) break;
            const node = state >> 2;
            const facing = state & 3;
            const spent = cost[state];
            if (node === goal) {
                const turn = arrive < 0 || arrive === facing ? 0 : (arrive + 2) % 4 === facing ? 2 * bendPenalty : bendPenalty;
                if (spent + turn < cost[terminal]) {
                    cost[terminal] = spent + turn;
                    parent[terminal] = state;
                    heap.push(spent + turn, terminal);
                }
                continue;
            }
            const i = node % width;
            const j = Math.floor(node / width);
            for (let next = 0; next < 4; next++) {
                if (next === (facing + 2) % 4) continue;
                const ni = i + DX[next];
                const nj = j + DY[next];
                if (ni < 0 || nj < 0 || ni >= width || nj >= grid.ys.length) continue;
                const blocked =
                    next === 1 ? grid.horizontal[j * width + i] :
                    next === 3 ? grid.horizontal[j * width + ni] :
                    next === 2 ? grid.vertical[j * width + i] :
                    grid.vertical[nj * width + i];
                if (blocked === 1) continue;
                const neighbour = nj * width + ni;
                const target = neighbour * 4 + next;
                const length = Math.abs(grid.xs[ni] - grid.xs[i]) + Math.abs(grid.ys[nj] - grid.ys[j]);
                const total = spent + length + (next === facing ? 0 : bendPenalty);
                if (total < cost[target]) {
                    cost[target] = total;
                    parent[target] = state;
                    heap.push(total + estimate(neighbour), target);
                }
            }
        }
        if (parent[terminal] < 0) return undefined;
        const nodes: number[] = [];
        const last = parent[terminal];
        for (let state = last; state >= 0; state = parent[state]) {
            nodes.push(state >> 2);
            if (state === first) break;
        }
        return { nodes: nodes.reverse(), heading: last & 3 };
    };

    return {
        route(from, to, passable, waypoints = []) {
            const start = stub(from, margin);
            const end = stub(to, margin);
            const stops = [start, ...waypoints, end];
            if (stops.some((point) => inside(point, passable))) return undefined;
            const grid = gridOf(stops, passable);
            const width = grid.xs.length;
            const nodeOf = (point: Point): number =>
                lowerBound(grid.ys, point[1]) * width + lowerBound(grid.xs, point[0]);
            const path: Point[] = [from.point, start];
            let heading = HEADING[from.side];
            for (let leg = 1; leg < stops.length; leg++) {
                const arrive = leg === stops.length - 1 ? (HEADING[to.side] + 2) % 4 : -1;
                const found = search(grid, nodeOf(stops[leg - 1]), heading, nodeOf(stops[leg]), arrive);
                if (found === undefined) return undefined;
                for (const node of found.nodes) path.push([grid.xs[node % width], grid.ys[Math.floor(node / width)]]);
                heading = found.heading;
            }
            path.push(to.point);
            return merge(path);
        }
    };
}

/** An elbow route with no obstacle checks: out of `from` along its side by margin, one or two bends, into `to` */
export function elbow(from: RouteEnd, to: RouteEnd, margin = 12): Point[] {
    const a = stub(from, margin);
    const b = stub(to, margin);
    const fromLevel = from.side === 'e' || from.side === 'w';
    const toLevel = to.side === 'e' || to.side === 'w';
    let middle: Point[];
    if (fromLevel && !toLevel) middle = [[b[0], a[1]]];
    else if (!fromLevel && toLevel) middle = [[a[0], b[1]]];
    else if (fromLevel) {
        const x = from.side === to.side ? (from.side === 'e' ? Math.max(a[0], b[0]) : Math.min(a[0], b[0])) : (a[0] + b[0]) / 2;
        middle = [[x, a[1]], [x, b[1]]];
    } else {
        const y = from.side === to.side ? (from.side === 's' ? Math.max(a[1], b[1]) : Math.min(a[1], b[1])) : (a[1] + b[1]) / 2;
        middle = [[a[0], y], [b[0], y]];
    }
    return merge([from.point, a, ...middle, b, to.point]);
}

/**
 * Spreads segments of different routes that lie on the same line and overlap, `spacing` apart and centred on the
 * original line. Only interior segments move (never a route's first or last segment); moving a segment moves the ends
 * of its neighbours with it, so every route stays orthogonal and connected
 */
export function nudge(routes: readonly (readonly Point[])[], spacing: number): Point[][] {
    const result = routes.map((route) => merge(route).map((point): [number, number] => [point[0], point[1]]));
    interface Segment {
        readonly route: number;
        readonly index: number;
        readonly level: boolean;
        readonly line: number;
        readonly low: number;
        readonly high: number;
    }
    const lines = new Map<string, Segment[]>();
    result.forEach((route, at) => {
        for (let index = 1; index + 2 < route.length; index++) {
            const a = route[index];
            const b = route[index + 1];
            const level = a[1] === b[1];
            if (!level && a[0] !== b[0]) continue;
            const segment: Segment = {
                route: at,
                index,
                level,
                line: level ? a[1] : a[0],
                low: level ? Math.min(a[0], b[0]) : Math.min(a[1], b[1]),
                high: level ? Math.max(a[0], b[0]) : Math.max(a[1], b[1])
            };
            const key = `${level ? 'h' : 'v'}${segment.line}`;
            const list = lines.get(key);
            if (list === undefined) lines.set(key, [segment]);
            else list.push(segment);
        }
    });
    const moves: { segment: Segment; offset: number }[] = [];
    const keys = [...lines.keys()].sort();
    for (const key of keys) {
        const list = (lines.get(key) ?? []).slice().sort((a, b) => a.low - b.low || a.route - b.route || a.index - b.index);
        let group: Segment[] = [];
        let reach = -Infinity;
        const flush = (): void => {
            if (new Set(group.map((segment) => segment.route)).size > 1) {
                const ordered = group.slice().sort((a, b) => a.route - b.route || a.index - b.index);
                ordered.forEach((segment, at) => moves.push({ segment, offset: (at - (ordered.length - 1) / 2) * spacing }));
            }
            group = [];
        };
        for (const segment of list) {
            if (group.length > 0 && segment.low >= reach) flush();
            group.push(segment);
            reach = group.length === 1 ? segment.high : Math.max(reach, segment.high);
        }
        flush();
    }
    for (const { segment, offset } of moves) {
        const route = result[segment.route];
        const axis = segment.level ? 1 : 0;
        route[segment.index][axis] = segment.line + offset;
        route[segment.index + 1][axis] = segment.line + offset;
    }
    return result;
}
