import type { JsonValue } from '@punyts/stateui-app/core';
import { shapeBounds, transformBounds, transformOf } from '../drawing/geometry.js';
import type { Bounds, Matrix } from '../drawing/geometry.js';
import type { ShapeTree } from '../drawing/tree.js';
import { findTree } from '../connect/endpoints.js';
import { circle, grid, layered } from './layered.js';
import type { LayoutDirection, LayoutEdge, LayoutItem, LayoutPlace } from './layered.js';
import { layoutTree } from './layoutTree.js';

/**
 * Arrangement (docs/design/stateui-2d-connectors.md): a `drawGroup` with `arrange` places its children from the
 * connectors among them, so a diagram needs no coordinates. Pure: `arrangeShapes` gives a new tree.
 */

/** The arrangements a group may ask for, a closed list */
export const ARRANGE_KINDS = ['layered', 'tree', 'grid', 'circle'] as const;

export type ArrangeKind = (typeof ARRANGE_KINDS)[number];

/** The directions a layered arrangement runs, a closed list */
export const ARRANGE_DIRECTIONS = ['down', 'right', 'up', 'left'] as const;

/** An `arrange` value once read */
export interface Arrangement {
    readonly kind: ArrangeKind;
    readonly direction: LayoutDirection;
    readonly gap?: number;
    readonly layerGap?: number;
    readonly columns?: number;
}

/** The anchor sides a connector of an arranged group prefers, by direction: where it leaves and where it arrives */
const FACING: Readonly<Record<LayoutDirection, readonly [string, string]>> = { down: ['s', 'n'], up: ['n', 's'], right: ['e', 'w'], left: ['w', 'e'] };

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** An `arrange` value as an arrangement, or undefined when it names no kind */
export function readArrangement(value: JsonValue | undefined): Arrangement | undefined {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
    const { kind, direction, gap, layerGap, columns } = value as Record<string, unknown>;
    if (!(ARRANGE_KINDS as readonly unknown[]).includes(kind)) return undefined;
    return {
        kind: kind as ArrangeKind,
        direction: (ARRANGE_DIRECTIONS as readonly unknown[]).includes(direction) ? (direction as LayoutDirection) : kind === 'tree' ? 'right' : 'down',
        ...(finite(gap) && { gap }),
        ...(finite(layerGap) && { layerGap }),
        ...(finite(columns) && columns >= 1 && { columns: Math.floor(columns) })
    };
}

/** A shape an arrangement places, with the transform of the repeat it is a copy in (drawn inside it) */
interface Item {
    readonly shape: ShapeTree;
    readonly outer?: Matrix;
}

/** The shapes an arrangement places: a group's children but connectors, a repeat's copies in its place */
function itemsOf(group: ShapeTree): Item[] {
    const items: Item[] = [];
    for (const child of group.children) {
        if (child.kind === 'connector') continue;
        if (child.kind === 'drawRepeat') {
            const outer = transformOf(child);
            for (const copy of child.children) if (copy.kind !== 'connector') items.push({ shape: copy, outer });
        } else items.push({ shape: child });
    }
    return items;
}

/** An item's bounds in the group's coordinates */
function boundsIn(shape: ShapeTree, outer: Matrix | undefined): Bounds | undefined {
    const box = shapeBounds(shape);
    return box === undefined || outer === undefined ? box : transformBounds(outer, box);
}

const numberOr0 = (value: JsonValue | undefined): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

/** The connectors of a group: its own and its repeats' copies */
function connectorsOf(group: ShapeTree): ShapeTree[] {
    const found: ShapeTree[] = [];
    for (const child of group.children) {
        if (child.kind === 'connector') found.push(child);
        if (child.kind === 'drawRepeat') found.push(...child.children.filter((copy) => copy.kind === 'connector'));
    }
    return found;
}

/** The item a connector end names: the item that is the shape or holds it */
function itemOf(shapes: readonly ShapeTree[], items: readonly Item[], value: JsonValue | undefined): ShapeTree | undefined {
    if (typeof value !== 'string') return undefined;
    const shape = findTree(shapes, value);
    if (shape === undefined) return undefined;
    return items.find((item) => shape.path === item.shape.path || shape.path.startsWith(`${item.shape.path}.`))?.shape;
}

/** Where each item's bounds go, top-left in the group's coordinates, by item path */
export function placeItems(shapes: readonly ShapeTree[], group: ShapeTree, arrangement: Arrangement): Map<string, LayoutPlace> {
    const items = itemsOf(group);
    const sized: LayoutItem[] = [];
    for (const item of items) {
        const box = boundsIn(item.shape, item.outer);
        sized.push({ id: item.shape.path, width: box?.width ?? 0, height: box?.height ?? 0 });
    }
    const edges: LayoutEdge[] = [];
    for (const connector of connectorsOf(group)) {
        const from = itemOf(shapes, items, connector.properties.from);
        const to = itemOf(shapes, items, connector.properties.to);
        if (from !== undefined && to !== undefined && from !== to) edges.push({ from: from.path, to: to.path });
    }
    const { gap, layerGap, columns } = arrangement;
    switch (arrangement.kind) {
        case 'layered':
            return layered(sized, edges, { direction: arrangement.direction, ...(gap !== undefined && { gap }), ...(layerGap !== undefined && { layerGap }) });
        case 'grid':
            return grid(sized, { ...(columns !== undefined && { columns }), ...(gap !== undefined && { gap }) });
        case 'circle':
            return circle(sized, { ...(gap !== undefined && { gap }) });
        case 'tree': {
            const parents = new Map<string, string>();
            for (const edge of edges) if (!parents.has(edge.to)) parents.set(edge.to, edge.from);
            const placed = layoutTree({
                nodes: sized.map((item) => ({ id: item.id, parent: parents.get(item.id) ?? null, width: item.width, height: item.height })),
                options: { ...(gap !== undefined && { rowGap: gap }), ...(layerGap !== undefined && { columnGap: layerGap }) }
            });
            return new Map(placed.nodes.map((node) => [node.id, { x: node.x, y: node.y }]));
        }
    }
}

/**
 * A shape moved so its bounds' top-left, in the group's coordinates, is at `place`, and no longer draggable. A change
 * of `x` or `y` moves the bounds through the shape's own rotate and scale (for a shape positioned by them) and the
 * repeat it is in, so the change is solved from how a unit step of each moves the bounds
 */
function moveTo(item: ShapeTree, place: LayoutPlace, outer?: Matrix): ShapeTree {
    const properties = { ...item.properties };
    delete properties.draggable;
    const x = numberOr0(properties.x);
    const y = numberOr0(properties.y);
    const at = (px: number, py: number): Bounds | undefined => boundsIn({ ...item, properties: { ...item.properties, x: px, y: py } }, outer);
    const box = at(x, y);
    const stepX = at(x + 1, y);
    const stepY = at(x, y + 1);
    if (box !== undefined && stepX !== undefined && stepY !== undefined) {
        const [a, b, c, d] = [stepX.x - box.x, stepY.x - box.x, stepX.y - box.y, stepY.y - box.y];
        const wantX = place.x - box.x;
        const wantY = place.y - box.y;
        const det = a * d - b * c;
        if (Math.abs(det) > 1e-9) {
            properties.x = x + (d * wantX - b * wantY) / det;
            properties.y = y + (a * wantY - c * wantX) / det;
        } else {
            properties.x = x + wantX;
            properties.y = y + wantY;
        }
    }
    return { ...item, properties };
}

/** The x and y each item gets, as an arrangement writes them once (the `arrange` command); by item path */
export function arrangedPositions(shapes: readonly ShapeTree[], group: ShapeTree, arrangement: Arrangement): Map<string, { x: number; y: number }> {
    const places = placeItems(shapes, group, arrangement);
    const result = new Map<string, { x: number; y: number }>();
    for (const item of itemsOf(group)) {
        const place = places.get(item.shape.path);
        if (place === undefined) continue;
        const moved = moveTo(item.shape, place, item.outer);
        result.set(item.shape.path, { x: Math.round((moved.properties.x as number) * 100) / 100, y: Math.round((moved.properties.y as number) * 100) / 100 });
    }
    return result;
}

/** One group arranged: its items placed, its connectors told which sides face along the arrangement */
function arrangeGroup(shapes: readonly ShapeTree[], group: ShapeTree, arrangement: Arrangement): ShapeTree {
    const places = placeItems(shapes, group, arrangement);
    const [leave, arrive] = arrangement.kind === 'layered' ? FACING[arrangement.direction] : arrangement.kind === 'tree' ? FACING.right : [undefined, undefined];
    const visit = (shape: ShapeTree, outer?: Matrix): ShapeTree => {
        if (shape.kind === 'connector') {
            if (leave === undefined) return shape;
            return { ...shape, properties: { preferFrom: leave, preferTo: arrive as string, ...shape.properties } };
        }
        if (shape.kind === 'drawRepeat' && outer === undefined) {
            const matrix = transformOf(shape);
            return { ...shape, children: shape.children.map((copy) => visit(copy, matrix)) };
        }
        const place = places.get(shape.path);
        return place === undefined ? shape : moveTo(shape, place, outer);
    };
    return { ...group, children: group.children.map((child) => visit(child)) };
}

/**
 * The tree with each group that has an `arrange` (a known kind) holding its children where the arrangement puts them,
 * inner groups first, so an outer arrangement sees their final sizes. Arranged shapes lose `draggable`. The same tree
 * when no group arranges
 */
export function arrangeShapes(shapes: readonly ShapeTree[]): readonly ShapeTree[] {
    let any = false;
    const visit = (shape: ShapeTree): ShapeTree => {
        if (shape.children.length === 0) return shape;
        const children = shape.children.map(visit);
        let next = children.some((child, index) => child !== shape.children[index]) ? { ...shape, children } : shape;
        const arrangement = shape.kind === 'drawGroup' ? readArrangement(shape.properties.arrange) : undefined;
        if (arrangement !== undefined) {
            any = true;
            next = arrangeGroup(shapes, next, arrangement);
        }
        return next;
    };
    const result = shapes.map(visit);
    return any ? result : shapes;
}
