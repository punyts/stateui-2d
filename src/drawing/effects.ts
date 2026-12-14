import { DRAW_EFFECTS, DRAW_SHADINGS } from '@punyts/stateui-app/core';
import type { DrawEffect } from '@punyts/stateui-app/core';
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

