import type { JsonValue } from '@punyts/stateui-app/core';
import { applyMatrix, invert, IDENTITY } from '../drawing/geometry.js';
import type { Bounds, Matrix } from '../drawing/geometry.js';
import type { ShapeIssue } from '../drawing/render.js';
import { locateShape } from '../drawing/tree.js';
import type { ShapeTree } from '../drawing/tree.js';
import { arrangeShapes } from '../diagram/arrange.js';
import { anchorsOf, chainMatrix, findTree, obstaclesOf, pointOf, SIDE_VECTORS, sideOf } from './endpoints.js';
import type { Anchor, Obstacle } from './endpoints.js';
import { BASE_WIDTH, endPaint, endShape, isLineEnd } from './ends.js';
import type { LineEnd } from './ends.js';
import { createOrthogonalRouter, elbow, nudge } from './routes/orthogonal.js';
import type { OrthogonalRouter, Point, Side } from './routes/orthogonal.js';

/**
 * Connectors (docs/design/stateui-2d-connectors.md). `resolveConnectors` turns each `connector` of a drawing's tree into
 * a group the renderers draw: its route as a `path`, its line ends and its label. A connector names the shapes it
 * joins by key path and, optionally, the anchors; the route follows them wherever they are. Pure and deterministic:
 * the same tree gives the same routes.
 */

/** The routes a connector takes, a closed list */
export const ROUTES = ['straight', 'orthogonal', 'curved'] as const;

export type Route = (typeof ROUTES)[number];

/** The most connectors of one drawing routed round other shapes; past it an orthogonal connector takes an elbow */
export const MAX_ROUTED_CONNECTORS = 500;

/** How far a route keeps from other shapes and leaves an anchor before it turns, in drawing units */
export const ROUTE_MARGIN = 12;

/** How far apart overlapping segments of different routes are spread */
export const ROUTE_SPACING = 6;

/** The paint a connector has when it sets none */
export const CONNECTOR_STROKE = '{color.border.strong}';
export const CONNECTOR_FILL = '{color.surface.base}';
export const CONNECTOR_WIDTH = 1.5;

/** The text of a connector's label */
const LABEL_SIZE = 12;
const LABEL_FONT = '{font.family.sans}';
const LABEL_INK = '{color.text.base}';

/** What `resolveConnectors` gives: the tree with every connector drawn as a group, and the connectors it could not draw */
export interface ResolvedTree {
    readonly shapes: readonly ShapeTree[];
    readonly issues: readonly ShapeIssue[];
}

/** One end of a connector once read: the shape it joins (absent for a point) and the anchors it may attach at */
interface End {
    readonly shapePath?: string;
    readonly anchors: readonly Anchor[];
    /** True when the shape names no anchors: a straight route meets its bounds on the line to the other end */
    readonly implicit: boolean;
    readonly box?: Bounds;
    /** The obstacles this end may pass through: its shape and those holding it */
    readonly passable: ReadonlySet<number>;
}

/** A piece of a route: straight segments through points, or cubic Béziers (a start, then three points a curve) */
type RoutePath = { readonly kind: 'poly'; readonly points: Point[] } | { readonly kind: 'bezier'; readonly points: Point[] };

interface Pending {
    readonly connector: ShapeTree;
    readonly chain: readonly ShapeTree[];
    readonly route: Route;
    readonly from: End;
    readonly to: End;
    path: RoutePath;
    readonly follows: string[];
    readonly ends: [Point, Point];
}

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** Every connector of the tree with the shapes from the top down to it, in drawing order */
function connectorsOf(shapes: readonly ShapeTree[]): ShapeTree[][] {
    const found: ShapeTree[][] = [];
    const visit = (list: readonly ShapeTree[], above: readonly ShapeTree[]): void => {
        for (const shape of list) {
            if (shape.kind === 'connector') found.push([...above, shape]);
            else if (shape.children.length > 0) visit(shape.children, [...above, shape]);
        }
    };
    visit(shapes, []);
    return found;
}

const contains = (box: Bounds, [x, y]: Point): boolean => x > box.x && x < box.x + box.width && y > box.y && y < box.y + box.height;

/** The obstacles a shape (or a point) may pass through: itself, what it holds, what holds it, and those whose bounds hold its centre */
function passableFor(obstacles: readonly Obstacle[], path: string | undefined, centre: Point): Set<number> {
    const passable = new Set<number>();
    obstacles.forEach((obstacle, index) => {
        const related = path !== undefined && (obstacle.path === path || obstacle.path.startsWith(`${path}.`) || path.startsWith(`${obstacle.path}.`));
        if (related || contains(obstacle.box, centre)) passable.add(index);
    });
    return passable;
}

/** Reads one end of a connector: a key path (with its anchor) or a point; a phrase when it joins nothing */
function readEnd(shapes: readonly ShapeTree[], obstacles: readonly Obstacle[], connector: ShapeTree, name: 'from' | 'to'): End | string {
    const value = connector.properties[name];
    const point = pointOf(value);
    if (point !== undefined) return { anchors: [{ name: '', point, direction: [0, 0], side: 'e' }], implicit: false, passable: passableFor(obstacles, undefined, point) };
    if (typeof value !== 'string' || value === '') return `property "${name}" names no shape and is no point`;
    const shape = findTree(shapes, value);
    if (shape === undefined) return `property "${name}" names no shape of the drawing`;
    const { anchors, implicit, box } = anchorsOf(shapes, shape.path);
    if (anchors.length === 0) return `property "${name}" names a shape that has no size`;
    const anchorName = connector.properties[`${name}Anchor`];
    let usable: readonly Anchor[] = anchors;
    const named = typeof anchorName === 'string' && anchorName !== '' && anchorName !== 'auto';
    if (named) {
        usable = anchors.filter((anchor) => anchor.name === anchorName);
        if (usable.length === 0) return `property "${name}Anchor" names no anchor of its shape`;
    } else {
        // An arranged group prefers the sides that face along its direction (`arrangeShapes` sets the hint)
        const prefer = connector.properties[name === 'from' ? 'preferFrom' : 'preferTo'];
        const facing = anchors.filter((anchor) => anchor.side === prefer);
        if (facing.length > 0) usable = facing;
    }
    const centre: Point = box === undefined ? (usable[0] as Anchor).point : [box.x + box.width / 2, box.y + box.height / 2];
    // A named side of a shape with no anchors is kept; only `auto` meets its bounds on the line between the ends
    return { shapePath: shape.path, anchors: usable, implicit: implicit && !named, ...(box && { box }), passable: passableFor(obstacles, shape.path, centre) };
}

const sub = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1]];
const add = (a: Point, b: Point, scale = 1): Point => [a[0] + b[0] * scale, a[1] + b[1] * scale];
const dot = (a: Point, b: Point): number => a[0] * b[0] + a[1] * b[1];
const unit = (v: Point): Point => {
    const length = Math.hypot(v[0], v[1]);
    return length < 1e-9 ? [1, 0] : [v[0] / length, v[1] / length];
};

/** A point end leaves towards the other end, along the axis nearest that way */
function pointAnchor(anchor: Anchor, towards: Point): Anchor {
    if (anchor.name !== '') return anchor;
    const side = sideOf(sub(towards, anchor.point));
    return { ...anchor, direction: SIDE_VECTORS[side], side };
}

/** Where the line from a box's centre towards `towards` crosses the box's edge */
function edgePoint(box: Bounds, towards: Point): Point {
    const centre: Point = [box.x + box.width / 2, box.y + box.height / 2];
    const [dx, dy] = sub(towards, centre);
    if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) return centre;
    const sx = Math.abs(dx) < 1e-9 ? Infinity : box.width / 2 / Math.abs(dx);
    const sy = Math.abs(dy) < 1e-9 ? Infinity : box.height / 2 / Math.abs(dy);
    const scale = Math.min(sx, sy);
    return [centre[0] + dx * scale, centre[1] + dy * scale];
}

/**
 * The pair of anchors a route joins: of every pair the ends allow, the one with the shortest way between the points a
 * route leaves them at, plus a bend's worth for each end that faces away from the other and for ends that do not face
 * each other. Ties keep the earlier anchors
 */
function choosePair(from: End, to: End, route: Route): [Anchor, Anchor] {
    let best: [Anchor, Anchor] | undefined;
    let bestCost = Infinity;
    for (const rawA of from.anchors) {
        for (const rawB of to.anchors) {
            const a = pointAnchor(rawA, rawB.point);
            const b = pointAnchor(rawB, a.point);
            let cost: number;
            if (route === 'straight') {
                cost = Math.hypot(...sub(b.point, a.point));
            } else {
                const stubA = add(a.point, a.direction, ROUTE_MARGIN);
                const stubB = add(b.point, b.direction, ROUTE_MARGIN);
                const [dx, dy] = sub(stubB, stubA);
                cost = Math.abs(dx) + Math.abs(dy);
                if (dot(a.direction, sub(b.point, a.point)) <= 0) cost += 4 * ROUTE_MARGIN;
                if (dot(b.direction, sub(a.point, b.point)) <= 0) cost += 4 * ROUTE_MARGIN;
                if (dot(a.direction, b.direction) > -0.5) cost += 2 * ROUTE_MARGIN;
            }
            if (cost < bestCost - 1e-9) {
                bestCost = cost;
                best = [a, b];
            }
        }
    }
    if (best !== undefined) return best;
    // Every cost overflowed (anchors far outside any drawing): the first pair
    const a = pointAnchor(from.anchors[0] as Anchor, (to.anchors[0] as Anchor).point);
    return [a, pointAnchor(to.anchors[0] as Anchor, a.point)];
}

/** The points a route must pass through, in drawing units */
function waypointsOf(connector: ShapeTree): Point[] {
    const value = connector.properties.waypoints;
    if (!Array.isArray(value)) return [];
    return value.map(pointOf).filter((point): point is Point => point !== undefined);
}

/** A smooth curve through points: each span a cubic Bézier whose handles follow the neighbouring points (Catmull–Rom) */
function smoothThrough(points: readonly Point[], startDirection: Point, endDirection: Point): Point[] {
    const result: Point[] = [points[0] as Point];
    for (let index = 0; index < points.length - 1; index++) {
        const p0 = points[index] as Point;
        const p1 = points[index + 1] as Point;
        const span = Math.hypot(...sub(p1, p0));
        const before = index === 0 ? undefined : (points[index - 1] as Point);
        const after = index + 2 < points.length ? (points[index + 2] as Point) : undefined;
        const outDirection = before === undefined ? startDirection : unit(sub(p1, before));
        const inDirection = after === undefined ? endDirection : unit(sub(p0, after));
        result.push(add(p0, outDirection, span / 3), add(p1, inDirection, span / 3), p1);
    }
    return result;
}

/** A route through `points` as path data, to two decimals */
const num = (value: number): string => String(Math.round(value * 100) / 100);

function pathData(route: RoutePath): string {
    const [first, ...rest] = route.points as [Point, ...Point[]];
    let d = `M ${num(first[0])} ${num(first[1])}`;
    if (route.kind === 'poly') {
        for (const point of rest) d += ` L ${num(point[0])} ${num(point[1])}`;
    } else {
        for (let index = 0; index + 2 < rest.length; index += 3) {
            const [c1, c2, p] = [rest[index], rest[index + 1], rest[index + 2]] as [Point, Point, Point];
            d += ` C ${num(c1[0])} ${num(c1[1])} ${num(c2[0])} ${num(c2[1])} ${num(p[0])} ${num(p[1])}`;
        }
    }
    return d;
}

/** The route as a list of points close enough to measure: a Bézier sampled at 16 points a span */
function sampled(route: RoutePath): Point[] {
    if (route.kind === 'poly') return route.points;
    const points: Point[] = [route.points[0] as Point];
    for (let index = 1; index + 2 < route.points.length; index += 3) {
        const p0 = route.points[index - 1] as Point;
        const [c1, c2, p3] = [route.points[index], route.points[index + 1], route.points[index + 2]] as [Point, Point, Point];
        for (let step = 1; step <= 16; step++) {
            const t = step / 16;
            const u = 1 - t;
            const a = u * u * u;
            const b = 3 * u * u * t;
            const c = 3 * u * t * t;
            const e = t * t * t;
            points.push([a * p0[0] + b * c1[0] + c * c2[0] + e * p3[0], a * p0[1] + b * c1[1] + c * c2[1] + e * p3[1]]);
        }
    }
    return points;
}

/** The point at a fraction of a polyline's length */
function pointAlong(points: readonly Point[], fraction: number): Point {
    let total = 0;
    for (let index = 1; index < points.length; index++) total += Math.hypot(...sub(points[index] as Point, points[index - 1] as Point));
    let left = total * Math.min(1, Math.max(0, fraction));
    for (let index = 1; index < points.length; index++) {
        const a = points[index - 1] as Point;
        const b = points[index] as Point;
        const length = Math.hypot(...sub(b, a));
        if (left <= length && length > 0) return add(a, sub(b, a), left / length);
        left -= length;
    }
    return points[points.length - 1] as Point;
}

/** The direction a route arrives at its last point (`atEnd`) or leaves its first, pointing out of the route */
function endDirection(route: RoutePath, atEnd: boolean): Point {
    const points = route.points;
    if (atEnd) {
        const last = points[points.length - 1] as Point;
        for (let index = points.length - 2; index >= 0; index--) {
            const v = sub(last, points[index] as Point);
            if (Math.hypot(v[0], v[1]) > 1e-6) return unit(v);
        }
    } else {
        const first = points[0] as Point;
        for (let index = 1; index < points.length; index++) {
            const v = sub(first, points[index] as Point);
            if (Math.hypot(v[0], v[1]) > 1e-6) return unit(v);
        }
    }
    return [1, 0];
}

/** The route with an end drawn back by `length` along its last (or first) piece, so the line stops at a closed line end */
function trimmed(route: RoutePath, atEnd: boolean, length: number): RoutePath {
    if (length <= 0 || route.points.length < 2) return route;
    const points = [...route.points];
    const index = atEnd ? points.length - 1 : 0;
    const neighbour = atEnd ? points.length - 2 : 1;
    const tip = points[index] as Point;
    const span = Math.hypot(...sub(tip, points[neighbour] as Point));
    const back = Math.min(length, Math.max(0, span - 0.01));
    const shift = add([0, 0], endDirection(route, atEnd), -back);
    points[index] = add(tip, shift);
    // A Bézier's handle next to the end moves with it, so the curve keeps its shape
    if (route.kind === 'bezier') points[neighbour] = add(points[neighbour] as Point, shift);
    return { kind: route.kind, points };
}

/** A point and a vector out of drawing units into the coordinates a connector is drawn in */
function toLocal(inverse: Matrix, point: Point): Point {
    return applyMatrix(inverse, point[0], point[1]);
}

/** The group drawn for one connector: its route, its ends and its label */
function drawConnector(pending: Pending): ShapeTree {
    const { connector, chain } = pending;
    const props = connector.properties;
    const stroke = props.stroke ?? CONNECTOR_STROKE;
    const fill = props.fill ?? CONNECTOR_FILL;
    const width = finite(props.strokeWidth) ? props.strokeWidth : CONNECTOR_WIDTH;
    const inverse = invert(chainMatrix(chain.slice(0, -1))) ?? IDENTITY;
    let route = pending.path;
    const local = (point: Point): Point => toLocal(inverse, point);
    const children: ShapeTree[] = [];
    const endParts: ShapeTree[] = [];
    for (const [name, atEnd] of [
        ['start', false],
        ['end', true]
    ] as const) {
        const value = props[name] ?? (name === 'end' ? 'arrowFilled' : 'none');
        const shape = isLineEnd(value) ? endShape(value as LineEnd) : undefined;
        if (shape === undefined) continue;
        const tip = local((atEnd ? route.points[route.points.length - 1] : route.points[0]) as Point);
        const direction = endDirection(route, atEnd);
        const behind = local(add(atEnd ? (route.points[route.points.length - 1] as Point) : (route.points[0] as Point), direction, -1));
        const angle = (Math.atan2(tip[1] - behind[1], tip[0] - behind[0]) * 180) / Math.PI;
        const scale = width / BASE_WIDTH;
        const path = `${connector.path}.${name}`;
        endParts.push({
            kind: 'drawGroup',
            key: name,
            path,
            properties: { x: tip[0], y: tip[1], rotate: angle, scale, origin: [0, 0] },
            children: shape.parts.map((part, index) => ({
                kind: part.component,
                key: `p${index}`,
                path: `${path}.p${index}`,
                properties: { ...part.geometry, ...endPaint(part.look, stroke, fill, BASE_WIDTH) },
                children: []
            }))
        });
        route = trimmed(route, atEnd, shape.trim * scale);
    }
    const localRoute: RoutePath = { kind: route.kind, points: route.points.map(local) };
    const line: Record<string, JsonValue> = { d: pathData(localRoute), fill: 'none', stroke, strokeWidth: width, cap: props.cap ?? 'round', join: props.join ?? 'round' };
    if (props.dash !== undefined) line.dash = props.dash;
    children.push({ kind: 'path', key: 'line', path: `${connector.path}.line`, properties: line, children: [] }, ...endParts);
    const text = props._label;
    if (typeof text === 'string' && text !== '') {
        const at = local(pointAlong(sampled(pending.path), finite(props.labelAt) ? props.labelAt : 0.5));
        const textWidth = text.length * LABEL_SIZE * 0.6 + 8;
        const textHeight = LABEL_SIZE * 1.4;
        const path = `${connector.path}.label`;
        children.push({
            kind: 'drawGroup',
            key: 'label',
            path,
            properties: { x: at[0], y: at[1] },
            children: [
                { kind: 'rect', key: 'back', path: `${path}.back`, properties: { x: -textWidth / 2, y: -textHeight / 2, width: textWidth, height: textHeight, radius: 3, fill, stroke: 'transparent' }, children: [] },
                { kind: 'drawText', key: 'text', path: `${path}.text`, properties: { _text: text, x: 0, y: 0, anchor: 'middle', baseline: 'middle', font: LABEL_FONT, fontSize: LABEL_SIZE, fill: LABEL_INK }, children: [] }
            ]
        });
    }
    const own: Record<string, JsonValue> = {};
    for (const name of ['interactive', '_label', 'opacity', 'hidden', 'draggable'] as const) if (props[name] !== undefined) own[name] = props[name] as JsonValue;
    return { kind: 'drawGroup', key: connector.key, path: connector.path, properties: own, children, follows: pending.follows, ends: pending.ends, ...(connector.attrs && { attrs: connector.attrs }) };
}

/** The tree with the shapes at the paths in `replaced` swapped for their replacements, in one walk */
function replaceAll(shapes: readonly ShapeTree[], replaced: ReadonlyMap<string, ShapeTree>): readonly ShapeTree[] {
    let changed = false;
    const result = shapes.map((shape) => {
        const next = replaced.get(shape.path);
        if (next !== undefined) {
            changed = true;
            return next;
        }
        if (shape.children.length === 0) return shape;
        const children = replaceAll(shape.children, replaced);
        if (children === shape.children) return shape;
        changed = true;
        return { ...shape, children };
    });
    return changed ? result : shapes;
}

/**
 * The tree with every connector drawn as a group of its route, its line ends and its label, in the coordinates of the
 * group it is in. A connector whose ends name no shape (or an anchor its shape lacks) is left out and listed as an
 * issue (`SUI-RUN-DRAW`); a hidden one stays as it is (it draws nothing). The same tree when it has no connectors
 */
export function resolveConnectors(shapes: readonly ShapeTree[]): ResolvedTree {
    const chains = connectorsOf(shapes);
    if (chains.length === 0) return { shapes, issues: [] };
    const obstacles = obstaclesOf(shapes);
    let router: OrthogonalRouter | undefined;
    const issues: ShapeIssue[] = [];
    const pending: Pending[] = [];
    const left: string[] = [];
    let routed = 0;
    for (const chain of chains) {
        const connector = chain[chain.length - 1] as ShapeTree;
        if (connector.properties.hidden === true) continue;
        const from = readEnd(shapes, obstacles, connector, 'from');
        const to = readEnd(shapes, obstacles, connector, 'to');
        if (typeof from === 'string' || typeof to === 'string') {
            issues.push({ code: 'SUI-RUN-DRAW', path: connector.path, reason: `${typeof from === 'string' ? from : to}, so the connector is not drawn` });
            left.push(connector.path);
            continue;
        }
        const route: Route = (ROUTES as readonly unknown[]).includes(connector.properties.route) ? (connector.properties.route as Route) : 'straight';
        let [a, b] = choosePair(from, to, route);
        const waypoints = waypointsOf(connector);
        let path: RoutePath;
        if (route === 'straight') {
            // A shape with no anchors is met where the line to the other end crosses its bounds
            const towardsA = waypoints[0] ?? (to.implicit && to.box ? [to.box.x + to.box.width / 2, to.box.y + to.box.height / 2] : b.point);
            const start = from.implicit && from.box ? edgePoint(from.box, towardsA as Point) : a.point;
            const towardsB = waypoints[waypoints.length - 1] ?? start;
            const end = to.implicit && to.box ? edgePoint(to.box, towardsB) : b.point;
            path = { kind: 'poly', points: [start, ...waypoints, end] };
        } else if (route === 'curved') {
            path = { kind: 'bezier', points: smoothThrough([a.point, ...waypoints, b.point], a.direction, b.direction) };
        } else {
            routed++;
            let points: Point[] | undefined;
            if (routed <= MAX_ROUTED_CONNECTORS) {
                router ??= createOrthogonalRouter(
                    obstacles.map((obstacle) => obstacle.box),
                    { margin: ROUTE_MARGIN }
                );
                points = router.route({ point: a.point, side: a.side as Side }, { point: b.point, side: b.side as Side }, new Set([...from.passable, ...to.passable]), waypoints);
            }
            path = { kind: 'poly', points: points ?? elbow({ point: a.point, side: a.side as Side }, { point: b.point, side: b.side as Side }, ROUTE_MARGIN) };
        }
        const follows = [from.shapePath, to.shapePath].filter((each): each is string => each !== undefined);
        const first = path.points[0] as Point;
        const last = path.points[path.points.length - 1] as Point;
        pending.push({ connector, chain, route, from, to, path, follows, ends: [first, last] });
    }
    // Overlapping segments of orthogonal routes are spread apart
    const orthogonal = pending.filter((each) => each.route === 'orthogonal');
    if (orthogonal.length > 1) {
        const spread = nudge(
            orthogonal.map((each) => each.path.points),
            ROUTE_SPACING
        );
        orthogonal.forEach((each, index) => {
            each.path = { kind: 'poly', points: spread[index] as Point[] };
        });
    }
    const replaced = new Map<string, ShapeTree>();
    for (const each of pending) replaced.set(each.connector.path, drawConnector(each));
    for (const path of left) {
        const chain = locateShape(shapes, path);
        const connector = chain?.[chain.length - 1];
        if (connector !== undefined) replaced.set(path, { kind: 'drawGroup', key: connector.key, path, properties: { hidden: true }, children: [] });
    }
    return { shapes: replaceAll(shapes, replaced), issues };
}

/**
 * The tree a renderer draws for a drawing's tree: its arranged groups placed (`arrangeShapes`), then its connectors
 * drawn (`resolveConnectors`). The chart and any tree with neither come back as they are
 */
export function resolveDiagram(shapes: readonly ShapeTree[]): ResolvedTree {
    return resolveConnectors(arrangeShapes(shapes));
}
