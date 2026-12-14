import { DRAW_COLORS, DRAW_EFFECTS, DRAW_PATTERNS, DRAW_SHADINGS } from '@punyts/stateui-app/core';
import type { DrawEffect, DrawPattern } from '@punyts/stateui-app/core';
import type { ColorPaint, PaintResolver } from './paint.js';
import type { ShapeReader } from './shapeReader.js';
import type { ShapeKind, ShapeTree } from './tree.js';

/** How an effect looks, in drawing units: how far below the shape its shadow falls and the blur's standard deviation */
export interface EffectLook {
    readonly dy: number;
    readonly blur: number;
}

/** The look of each effect that draws: a drop shadow, a lift (a softer, wider shadow) and a glow (a halo with no offset) */
export const EFFECT_LOOKS: Readonly<Record<Exclude<DrawEffect, 'none'>, EffectLook>> = Object.freeze({
    shadow: { dy: 2, blur: 2 },
    lift: { dy: 6, blur: 6 },
    glow: { dy: 0, blur: 4 }
});

/** The theme colour of each effect when its shape gives no `effectColor` */
const DEFAULT_COLORS: Readonly<Record<Exclude<DrawEffect, 'none'>, string>> = {
    shadow: '{diagram.depth.shadow}',
    lift: '{diagram.depth.shadow}',
    glow: '{diagram.depth.glow}'
};

/** The effect a shape draws: its look and its colour, resolved */
export interface ShapeEffect {
    readonly effect: Exclude<DrawEffect, 'none'>;
    readonly look: EffectLook;
    readonly color: ColorPaint;
}

/**
 * The effect of a shape (`effect` and `effectColor`), or undefined when it draws none: `none` or unset, or a colour that
 * does not resolve to one (reported once through the resolver, as a fill is). Throws `Unusable` for an `effect` that is
 * not one of `DRAW_EFFECTS`
 */
export function readEffect(shape: ShapeTree, read: ShapeReader, resolver: PaintResolver): ShapeEffect | undefined {
    const effect = read.word('effect', DRAW_EFFECTS);
    if (effect === undefined || effect === 'none') return undefined;
    const own = shape.properties.effectColor;
    const value = own === undefined || own === null || own === '' ? DEFAULT_COLORS[effect] : own;
    const color = resolver.resolve(value, shape.path, 'effectColor');
    if (color.kind !== 'color') return undefined;
    return { effect, look: EFFECT_LOOKS[effect], color };
}

/** The built-in paint the `depth` shading fills its overlay with, placed on each shape's own box */
export const DEPTH_PAINT = 'diagramDepth';

/** The closed shapes whose filled area the `depth` shading lays its overlay over */
const SHADED_KINDS: ReadonlySet<ShapeKind> = new Set(['rect', 'circle', 'ellipse', 'polygon', 'path']);

/** True for a shape kind the `depth` shading draws an overlay for */
export const isShadedKind = (kind: ShapeKind): boolean => SHADED_KINDS.has(kind);

/**
 * Whether a shape is under the `depth` shading: its own `shading`, or the one it inherits from its groups when it sets
 * none. The group a connector is drawn as passes none down. Throws `Unusable` for a `shading` that is not one of
 * `DRAW_SHADINGS`
 */
export function readShading(shape: ShapeTree, read: ShapeReader, inherited: boolean): boolean {
    if (shape.follows !== undefined) return false;
    const own = read.word('shading', DRAW_SHADINGS);
    return own === undefined ? inherited : own === 'depth';
}


/** Whether a drawing's top shapes paint in their own colours: unless its `colors` is `theme` */
export const rootOwn = (colors: unknown): boolean => colors !== 'theme';

/**
 * Whether a shape paints in its own colours: its own `colors`, or the one it inherits from its groups when it sets none.
 * Throws `Unusable` for a `colors` that is not one of `DRAW_COLORS`
 */
export function readColors(read: ShapeReader, inherited: boolean): boolean {
    const own = read.word('colors', DRAW_COLORS);
    return own === undefined ? inherited : own === 'own';
}

const set = (value: unknown): boolean => value !== undefined && value !== null && value !== '';

/**
 * The shape as it paints under `colors: own`: its `ownFill`, `ownStroke` and `ownPatternColor` in place of its `fill`,
 * `stroke` and `patternColor` where it gives them; the shape itself when it gives none
 */
export function ownPainted(shape: ShapeTree): ShapeTree {
    const { ownFill, ownStroke, ownPatternColor } = shape.properties;
    if (!set(ownFill) && !set(ownStroke) && !set(ownPatternColor)) return shape;
    const properties = { ...shape.properties };
    if (set(ownFill)) properties.fill = ownFill;
    if (set(ownStroke)) properties.stroke = ownStroke;
    if (set(ownPatternColor)) properties.patternColor = ownPatternColor;
    return { ...shape, properties };
}

/** The size of a pattern's tile when a shape gives no `patternSize`, in drawing units */
export const PATTERN_SIZE = 6;

/** A pattern a shape draws over its fill: one tile's path (filled, nonzero), the tile's size and the colour, resolved */
export interface ShapePattern {
    readonly pattern: Exclude<DrawPattern, 'none'>;
    readonly size: number;
    readonly tile: string;
    readonly color: ColorPaint;
}

const n = (value: number): string => String(Math.round(value * 1000) / 1000);

/** The path of one tile of a pattern of tile size `s`, at the origin; tiles repeat every `s` both ways */
export function patternTile(pattern: Exclude<DrawPattern, 'none'>, s: number): string {
    switch (pattern) {
        case 'dots': {
            const c = s / 2;
            const r = s * 0.2;
            return `M ${n(c - r)} ${n(c)} A ${n(r)} ${n(r)} 0 1 0 ${n(c + r)} ${n(c)} A ${n(r)} ${n(r)} 0 1 0 ${n(c - r)} ${n(c)} Z`;
        }
        case 'stripes': {
            // A band along the diagonal from the bottom left to the top right, and its pieces in the two corners
            const h = s * 0.2;
            return `M 0 ${n(s - h)} L ${n(s - h)} 0 L ${n(s)} 0 L ${n(s)} ${n(h)} L ${n(h)} ${n(s)} L 0 ${n(s)} Z M 0 0 L ${n(h)} 0 L 0 ${n(h)} Z M ${n(s)} ${n(s - h)} L ${n(s)} ${n(s)} L ${n(s - h)} ${n(s)} Z`;
        }
        case 'checks': {
            const h = s / 2;
            return `M 0 0 L ${n(h)} 0 L ${n(h)} ${n(h)} L 0 ${n(h)} Z M ${n(h)} ${n(h)} L ${n(s)} ${n(h)} L ${n(s)} ${n(s)} L ${n(h)} ${n(s)} Z`;
        }
        case 'grid': {
            const t = s * 0.12;
            return `M 0 0 L ${n(s)} 0 L ${n(s)} ${n(t)} L 0 ${n(t)} Z M 0 ${n(t)} L ${n(t)} ${n(t)} L ${n(t)} ${n(s)} L 0 ${n(s)} Z`;
        }
    }
}

/**
 * The pattern a closed shape draws over its fill (`pattern`, `patternColor`, `patternSize`), or undefined when it draws
 * none: `none` or unset, a kind that is not closed, or a colour that does not resolve to one. With no `patternColor` the
 * pattern takes the shape's `stroke`. Throws `Unusable` for a `pattern` that is not one of `DRAW_PATTERNS`
 */
export function readPattern(shape: ShapeTree, read: ShapeReader, resolver: PaintResolver): ShapePattern | undefined {
    const pattern = read.word('pattern', DRAW_PATTERNS);
    if (pattern === undefined || pattern === 'none' || !isShadedKind(shape.kind)) return undefined;
    const size = read.number('patternSize', 0) ?? PATTERN_SIZE;
    if (size <= 0) return undefined;
    const value = set(shape.properties.patternColor) ? shape.properties.patternColor : shape.properties.stroke;
    if (!set(value)) return undefined;
    const color = resolver.resolve(value, shape.path, 'patternColor');
    if (color.kind !== 'color' || color.css === 'transparent' || color.css === 'none') return undefined;
    return { pattern, size, tile: patternTile(pattern, size), color };
}
