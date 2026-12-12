import type { JsonValue } from '@punyts/stateui-app/core';

/**
 * The line ends a connector draws at its `start` and `end` (docs/design/stateui-2d-connectors.md): arrowheads and the
 * marks of ER, UML and other notations. Each is drawn pointing along +x with its tip at 0, 0 and reaching back to the
 * left, for a stroke of `BASE_WIDTH`; the connector places and turns it at the route's end and scales it with its own
 * stroke width
 */

/** The line ends, a closed list; `none` draws nothing */
export const LINE_ENDS = [
    'none',
    'arrowOpen',
    'arrowFilled',
    'arrowHollow',
    'arrowStealth',
    'diamondFilled',
    'diamondHollow',
    'circle',
    'dot',
    'bar',
    'one',
    'many',
    'oneOrMany',
    'zeroOrOne',
    'zeroOrMany',
    'cross',
    'halfArrow',
    'socket',
    'ball'
] as const;

export type LineEnd = (typeof LINE_ENDS)[number];

/** True for a line end name */
export const isLineEnd = (value: unknown): value is LineEnd => (LINE_ENDS as readonly unknown[]).includes(value);

/** The stroke width the ends are drawn for; a wider stroke scales them up */
export const BASE_WIDTH = 1.5;

/** How a part of an end is painted: in the connector's stroke (`ink`), filled with it (`solid`), or filled with its `fill` (`hollow`) */
type Look = 'ink' | 'solid' | 'hollow';

/** One part of an end: a node of a shape kind and its geometry, and how it is painted */
export interface EndPart {
    readonly component: 'path' | 'polygon' | 'circle';
    readonly geometry: Readonly<Record<string, JsonValue>>;
    readonly look: Look;
}

/** An end's parts and how far back from the tip the line stops, so it does not show through a closed end */
export interface EndShape {
    readonly parts: readonly EndPart[];
    readonly trim: number;
}

const ink = (d: string): EndPart => ({ component: 'path', geometry: { d }, look: 'ink' });
const poly = (points: [number, number][], look: Look): EndPart => ({ component: 'polygon', geometry: { points }, look });
const dot = (cx: number, r: number, look: Look): EndPart => ({ component: 'circle', geometry: { cx, cy: 0, r }, look });

const DIAMOND: [number, number][] = [
    [0, 0],
    [-9, -6],
    [-18, 0],
    [-9, 6]
];

const SHAPES: Readonly<Record<Exclude<LineEnd, 'none'>, EndShape>> = {
    arrowOpen: { parts: [ink('M -12 -6 L 0 0 L -12 6')], trim: 0 },
    arrowFilled: { parts: [poly([[0, 0], [-12, -6], [-12, 6]], 'solid')], trim: 12 },
    arrowHollow: { parts: [poly([[0, 0], [-14, -8], [-14, 8]], 'hollow')], trim: 14 },
    arrowStealth: { parts: [poly([[0, 0], [-14, -7], [-10, 0], [-14, 7]], 'solid')], trim: 10 },
    diamondFilled: { parts: [poly(DIAMOND, 'solid')], trim: 18 },
    diamondHollow: { parts: [poly(DIAMOND, 'hollow')], trim: 18 },
    circle: { parts: [dot(-5, 5, 'hollow')], trim: 10 },
    dot: { parts: [dot(-4, 4, 'solid')], trim: 4 },
    bar: { parts: [ink('M -4 -8 L -4 8')], trim: 0 },
    one: { parts: [ink('M -8 -8 L -8 8 M -14 -8 L -14 8')], trim: 0 },
    many: { parts: [ink('M -14 0 L 0 -8 M -14 0 L 0 0 M -14 0 L 0 8')], trim: 0 },
    oneOrMany: { parts: [ink('M -14 0 L 0 -8 M -14 0 L 0 8 M -18 -8 L -18 8')], trim: 0 },
    zeroOrOne: { parts: [ink('M -8 -8 L -8 8'), dot(-19, 5, 'hollow')], trim: 0 },
    zeroOrMany: { parts: [ink('M -14 0 L 0 -8 M -14 0 L 0 8'), dot(-20, 5, 'hollow')], trim: 0 },
    cross: { parts: [ink('M -10 -6 L -2 6 M -2 -6 L -10 6')], trim: 0 },
    halfArrow: { parts: [ink('M -12 -6 L 0 0')], trim: 0 },
    socket: { parts: [ink('M 0 -8 A 8 8 0 0 0 0 8')], trim: 0 },
    ball: { parts: [dot(-6, 6, 'hollow')], trim: 12 }
};

/** The shape of a line end, or undefined for `none` */
export const endShape = (end: LineEnd): EndShape | undefined => (end === 'none' ? undefined : SHAPES[end]);

/** The paint of a part: the connector's stroke colour and width, and its fill for a hollow part */
export function endPaint(look: Look, stroke: JsonValue, fill: JsonValue, width: number): Record<string, JsonValue> {
    switch (look) {
        case 'ink':
            return { fill: 'none', stroke, strokeWidth: width, cap: 'round', join: 'round' };
        case 'solid':
            return { fill: stroke, stroke, strokeWidth: 1, join: 'round' };
        case 'hollow':
            return { fill, stroke, strokeWidth: width, join: 'round' };
    }
}
