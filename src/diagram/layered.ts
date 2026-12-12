/**
 * Automatic layouts for boxes of known size: `layered` (the Sugiyama method, for graphs with a direction), `grid` and
 * `circle`. Each takes the items' sizes and gives each item its top-left corner, with the layout's bounding box starting
 * at 0, 0. They are pure and deterministic: equal inputs always give equal outputs
 */

/** A box to place: its id and size */
export interface LayoutItem {
    readonly id: string;
    readonly width: number;
    readonly height: number;
}

/** An edge between two items, by id */
export interface LayoutEdge {
    readonly from: string;
    readonly to: string;
}

/** Where the layers go: down is top to bottom, right is left to right; up and left are their mirrors */
export type LayoutDirection = 'down' | 'right' | 'up' | 'left';

export interface LayeredOptions {
    readonly direction?: LayoutDirection;
    /** The space between items of one layer; default 24 */
    readonly gap?: number;
    /** The space between layers; default 48 */
    readonly layerGap?: number;
}

export interface GridOptions {
    /** How many columns; default the square root of the number of items, rounded up */
    readonly columns?: number;
    /** The space between columns and between rows; default 24 */
    readonly gap?: number;
}

export interface CircleOptions {
    /** The space kept between neighbours on the circle; default 24 */
    readonly gap?: number;
}

/** The top-left corner of a placed item */
export interface LayoutPlace {
    x: number;
    y: number;
}

const SWEEPS = 8;
const RELAX_PASSES = 8;

/** One node of a component's layered graph: a real item or a dummy on a long edge */
interface LayerNode {
    readonly item: number;
    readonly cross: number;
    readonly main: number;
    readonly layer: number;
    readonly up: number[];
    readonly down: number[];
}

function size(value: number, fallback = 0): number {
    return Number.isFinite(value) && value >= 0 ? value : fallback;
}

/** The edges that name two different known items, each once, as pairs of item indexes */
function knownEdges(index: ReadonlyMap<string, number>, edges: readonly LayoutEdge[]): [number, number][] {
    const seen = new Set<string>();
    const pairs: [number, number][] = [];
    for (const edge of edges) {
        const from = index.get(edge.from);
        const to = index.get(edge.to);
        if (from === undefined || to === undefined || from === to) continue;
        const key = `${from},${to}`;
        if (seen.has(key)) continue;
        seen.add(key);
        pairs.push([from, to]);
    }
    return pairs;
}

/** The edges with every back edge of a depth-first search in item order reversed, each once */
function acyclic(count: number, pairs: readonly [number, number][]): [number, number][] {
    const out: number[][] = Array.from({ length: count }, () => []);
    pairs.forEach(([from], edge) => out[from].push(edge));
    const state = new Uint8Array(count);
    const reversed = new Set<number>();
    for (let root = 0; root < count; root++) {
        if (state[root] !== 0) continue;
        state[root] = 1;
        const stack: [number, number][] = [[root, 0]];
        while (stack.length > 0) {
            const top = stack[stack.length - 1];
            const node = top[0];
            if (top[1] < out[node].length) {
                const edge = out[node][top[1]++];
                const next = pairs[edge][1];
                if (state[next] === 1) reversed.add(edge);
                else if (state[next] === 0) {
                    state[next] = 1;
                    stack.push([next, 0]);
                }
            } else {
                state[node] = 2;
                stack.pop();
            }
        }
    }
    const seen = new Set<string>();
    const result: [number, number][] = [];
    pairs.forEach(([from, to], edge) => {
        const pair: [number, number] = reversed.has(edge) ? [to, from] : [from, to];
        const key = `${pair[0]},${pair[1]}`;
        if (seen.has(key)) return;
        seen.add(key);
        result.push(pair);
    });
    return result;
}

/** Each item's layer: the longest path to it from a source */
function layersOf(count: number, pairs: readonly [number, number][]): number[] {
    const out: number[][] = Array.from({ length: count }, () => []);
    const indegree = new Array<number>(count).fill(0);
    for (const [from, to] of pairs) {
        out[from].push(to);
        indegree[to]++;
    }
    const layer = new Array<number>(count).fill(0);
    const queue: number[] = [];
    for (let node = 0; node < count; node++) if (indegree[node] === 0) queue.push(node);
    for (let head = 0; head < queue.length; head++) {
        const node = queue[head];
        for (const next of out[node]) {
            layer[next] = Math.max(layer[next], layer[node] + 1);
            if (--indegree[next] === 0) queue.push(next);
        }
    }
    return layer;
}

/** The connected components, each its items in item order, ordered by their first item */
function componentsOf(count: number, pairs: readonly [number, number][]): number[][] {
    const parent = Array.from({ length: count }, (_, node) => node);
    const find = (node: number): number => {
        while (parent[node] !== node) {
            parent[node] = parent[parent[node]];
            node = parent[node];
        }
        return node;
    };
    for (const [from, to] of pairs) {
        const a = find(from);
        const b = find(to);
        if (a !== b) parent[Math.max(a, b)] = Math.min(a, b);
    }
    const groups = new Map<number, number[]>();
    for (let node = 0; node < count; node++) {
        const root = find(node);
        const group = groups.get(root);
        if (group === undefined) groups.set(root, [node]);
        else group.push(node);
    }
    return [...groups.values()];
}

/** The number of edge crossings between every two neighbouring layers */
function crossings(order: readonly (readonly number[])[], nodes: readonly LayerNode[]): number {
    let total = 0;
    for (let layer = 0; layer + 1 < order.length; layer++) {
        const position = new Map<number, number>();
        order[layer + 1].forEach((node, at) => position.set(node, at));
        const lines: [number, number][] = [];
        order[layer].forEach((node, at) => {
            for (const next of nodes[node].down) lines.push([at, position.get(next) ?? 0]);
        });
        for (let i = 0; i < lines.length; i++) {
            for (let j = i + 1; j < lines.length; j++) {
                if ((lines[i][0] - lines[j][0]) * (lines[i][1] - lines[j][1]) < 0) total++;
            }
        }
    }
    return total;
}

/** Sorts a layer by the barycentre of each node's neighbours in the fixed layer; a node without any keeps its place */
function reorder(layer: number[], fixed: readonly number[], nodes: readonly LayerNode[], side: 'up' | 'down'): void {
    const position = new Map<number, number>();
    fixed.forEach((node, at) => position.set(node, at));
    const keyed = layer.map((node, at) => {
        const neighbours = nodes[node][side];
        if (neighbours.length === 0) return { node, key: at };
        let sum = 0;
        for (const next of neighbours) sum += position.get(next) ?? 0;
        return { node, key: sum / neighbours.length };
    });
    keyed.sort((a, b) => a.key - b.key);
    keyed.forEach((entry, at) => {
        layer[at] = entry.node;
    });
}

function median(values: number[]): number {
    values.sort((a, b) => a - b);
    const middle = values.length >> 1;
    return values.length % 2 === 1 ? values[middle] : (values[middle - 1] + values[middle]) / 2;
}

/**
 * Places a layer's centres as near their desired centres as least squares allow while keeping their order and `gap`
 * between neighbours (pool-adjacent-violators over the centres less their packed offsets)
 */
function place(layer: readonly number[], desired: readonly number[], nodes: readonly LayerNode[], gap: number, centre: number[]): void {
    const offsets: number[] = [];
    let offset = 0;
    layer.forEach((node, at) => {
        if (at > 0) offset += nodes[layer[at - 1]].cross / 2 + gap + nodes[node].cross / 2;
        offsets.push(offset);
    });
    const blocks: { sum: number; count: number }[] = [];
    layer.forEach((_, at) => {
        blocks.push({ sum: desired[at] - offsets[at], count: 1 });
        while (blocks.length > 1) {
            const last = blocks[blocks.length - 1];
            const before = blocks[blocks.length - 2];
            if (before.sum / before.count <= last.sum / last.count) break;
            before.sum += last.sum;
            before.count += last.count;
            blocks.pop();
        }
    });
    let at = 0;
    for (const block of blocks) {
        const mean = block.sum / block.count;
        for (let k = 0; k < block.count; k++, at++) centre[layer[at]] = mean + offsets[at];
    }
}

interface ComponentLayout {
    readonly nodes: readonly LayerNode[];
    readonly centre: readonly number[];
}

function layoutComponent(
    members: readonly number[],
    pairs: readonly [number, number][],
    layer: readonly number[],
    cross: readonly number[],
    main: readonly number[],
    gap: number
): ComponentLayout {
    const nodes: LayerNode[] = [];
    const local = new Map<number, number>();
    for (const item of members) {
        local.set(item, nodes.length);
        nodes.push({ item, cross: cross[item], main: main[item], layer: layer[item], up: [], down: [] });
    }
    const link = (from: number, to: number): void => {
        nodes[from].down.push(to);
        nodes[to].up.push(from);
    };
    for (const [from, to] of pairs) {
        const start = local.get(from);
        const end = local.get(to);
        if (start === undefined || end === undefined) continue;
        let previous = start;
        for (let at = layer[from] + 1; at < layer[to]; at++) {
            const dummy = nodes.length;
            nodes.push({ item: -1, cross: 0, main: 0, layer: at, up: [], down: [] });
            link(previous, dummy);
            previous = dummy;
        }
        link(previous, end);
    }
    const depth = Math.max(...nodes.map((node) => node.layer)) + 1;
    const order: number[][] = Array.from({ length: depth }, () => []);
    nodes.forEach((node, at) => order[node.layer].push(at));

    let best = order.map((row) => row.slice());
    let fewest = crossings(best, nodes);
    for (let sweep = 0; sweep < SWEEPS && fewest > 0; sweep++) {
        for (let at = 1; at < depth; at++) reorder(order[at], order[at - 1], nodes, 'up');
        for (let at = depth - 2; at >= 0; at--) reorder(order[at], order[at + 1], nodes, 'down');
        const count = crossings(order, nodes);
        if (count < fewest) {
            fewest = count;
            best = order.map((row) => row.slice());
        }
    }

    const centre = new Array<number>(nodes.length).fill(0);
    for (const row of best) {
        let offset = 0;
        row.forEach((node, at) => {
            if (at > 0) offset += nodes[row[at - 1]].cross / 2 + gap + nodes[node].cross / 2;
            centre[node] = offset;
        });
    }
    const relax = (row: readonly number[], side: 'up' | 'down'): void => {
        const desired = row.map((node) => {
            const neighbours = nodes[node][side];
            return neighbours.length === 0 ? centre[node] : median(neighbours.map((next) => centre[next]));
        });
        place(row, desired, nodes, gap, centre);
    };
    for (let pass = 0; pass < RELAX_PASSES; pass++) {
        if (pass % 2 === 0) for (let at = 1; at < depth; at++) relax(best[at], 'up');
        else for (let at = depth - 2; at >= 0; at--) relax(best[at], 'down');
    }
    return { nodes, centre };
}

/**
 * Lays out a directed graph in layers (the Sugiyama method): cycles broken by reversing the back edges of a depth-first
 * search in item order, layers by the longest path from the sources, dummy nodes on edges that span layers, crossings
 * reduced by barycentre sweeps, and each item placed near the median of its neighbours. Edges naming unknown ids and
 * self-loops are ignored, items without edges stand in layer 0, and disconnected components stand side by side. Gives
 * the top-left corner of each item, in item order
 */
export function layered(items: readonly LayoutItem[], edges: readonly LayoutEdge[], options: LayeredOptions = {}): Map<string, LayoutPlace> {
    const direction = options.direction ?? 'down';
    const gap = size(options.gap ?? 24, 24);
    const layerGap = size(options.layerGap ?? 48, 48);
    const result = new Map<string, LayoutPlace>();
    if (items.length === 0) return result;

    const index = new Map<string, number>();
    items.forEach((item, at) => {
        if (!index.has(item.id)) index.set(item.id, at);
    });
    const vertical = direction === 'down' || direction === 'up';
    const cross = items.map((item) => size(vertical ? item.width : item.height));
    const main = items.map((item) => size(vertical ? item.height : item.width));
    const pairs = acyclic(items.length, knownEdges(index, edges));
    const layer = layersOf(items.length, pairs);

    const depths: number[] = [];
    layer.forEach((at, item) => {
        depths[at] = Math.max(depths[at] ?? 0, main[item]);
    });
    const starts: number[] = [];
    let start = 0;
    for (const depth of depths) {
        starts.push(start);
        start += depth + layerGap;
    }
    const total = start - layerGap;

    const places: { u: number; v: number }[] = new Array(items.length);
    let crossOffset = 0;
    for (const members of componentsOf(items.length, pairs)) {
        const { nodes, centre } = layoutComponent(members, pairs, layer, cross, main, gap);
        let low = Infinity;
        let high = -Infinity;
        nodes.forEach((node, at) => {
            if (node.item < 0) return;
            low = Math.min(low, centre[at] - node.cross / 2);
            high = Math.max(high, centre[at] + node.cross / 2);
        });
        nodes.forEach((node, at) => {
            if (node.item < 0) return;
            places[node.item] = {
                u: crossOffset + centre[at] - node.cross / 2 - low,
                v: starts[node.layer] + (depths[node.layer] - node.main) / 2
            };
        });
        crossOffset += high - low + gap;
    }

    items.forEach((item, at) => {
        if (result.has(item.id)) return;
        const { u, v } = places[at];
        if (direction === 'down') result.set(item.id, { x: u, y: v });
        else if (direction === 'up') result.set(item.id, { x: u, y: total - v - main[at] });
        else if (direction === 'right') result.set(item.id, { x: v, y: u });
        else result.set(item.id, { x: total - v - main[at], y: u });
    });
    return result;
}

/**
 * Lays items out in rows of `columns` cells, in item order: each column as wide as its widest item, each row as tall
 * as its tallest, each item centred in its cell
 */
export function grid(items: readonly LayoutItem[], options: GridOptions = {}): Map<string, LayoutPlace> {
    const result = new Map<string, LayoutPlace>();
    if (items.length === 0) return result;
    const gap = size(options.gap ?? 24, 24);
    const requested = options.columns ?? Math.ceil(Math.sqrt(items.length));
    const columns = Number.isFinite(requested) ? Math.max(1, Math.floor(requested)) : 1;
    const rows = Math.ceil(items.length / columns);
    const widths = new Array<number>(columns).fill(0);
    const heights = new Array<number>(rows).fill(0);
    items.forEach((item, at) => {
        widths[at % columns] = Math.max(widths[at % columns], size(item.width));
        heights[Math.floor(at / columns)] = Math.max(heights[Math.floor(at / columns)], size(item.height));
    });
    const lefts: number[] = [];
    let left = 0;
    for (const width of widths) {
        lefts.push(left);
        left += width + gap;
    }
    const tops: number[] = [];
    let top = 0;
    for (const height of heights) {
        tops.push(top);
        top += height + gap;
    }
    items.forEach((item, at) => {
        if (result.has(item.id)) return;
        const column = at % columns;
        const row = Math.floor(at / columns);
        result.set(item.id, {
            x: lefts[column] + (widths[column] - size(item.width)) / 2,
            y: tops[row] + (heights[row] - size(item.height)) / 2
        });
    });
    return result;
}

/**
 * Puts the items' centres on a circle in item order, the first at the top and going clockwise, with a radius large
 * enough that neighbours keep `gap` apart (measured by their diagonals) and at least the largest item's diagonal. A
 * single item stands at 0, 0
 */
export function circle(items: readonly LayoutItem[], options: CircleOptions = {}): Map<string, LayoutPlace> {
    const result = new Map<string, LayoutPlace>();
    if (items.length === 0) return result;
    const gap = size(options.gap ?? 24, 24);
    const count = items.length;
    const diagonals = items.map((item) => Math.hypot(size(item.width), size(item.height)));
    let radius = Math.max(...diagonals);
    if (count > 1) {
        const chord = 2 * Math.sin(Math.PI / count);
        for (let at = 0; at < count; at++) {
            const next = (at + 1) % count;
            radius = Math.max(radius, (diagonals[at] / 2 + diagonals[next] / 2 + gap) / chord);
        }
    }
    const corners = items.map((item, at) => {
        const angle = -Math.PI / 2 + (2 * Math.PI * at) / count;
        const x = count === 1 ? 0 : radius * Math.cos(angle);
        const y = count === 1 ? 0 : radius * Math.sin(angle);
        return { x: x - size(item.width) / 2, y: y - size(item.height) / 2 };
    });
    const left = Math.min(...corners.map((corner) => corner.x));
    const top = Math.min(...corners.map((corner) => corner.y));
    items.forEach((item, at) => {
        if (!result.has(item.id)) result.set(item.id, { x: corners[at].x - left, y: corners[at].y - top });
    });
    return result;
}
