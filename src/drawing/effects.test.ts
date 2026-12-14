import { describe, expect, it } from 'vitest';
import { EFFECT_LOOKS, isShadedKind, readEffect, readShading } from './effects.js';
import { createPaintResolver } from './paint.js';
import type { PaintIssue } from './paint.js';
import { ShapeReader, Unusable } from './shapeReader.js';
import type { ShapeTree } from './tree.js';

const PATH = '$.app.children.map.children.seat';

const rect = (properties: ShapeTree['properties']): ShapeTree => ({ kind: 'rect', key: 'seat', path: PATH, properties, children: [] });

const effectOf = (properties: ShapeTree['properties'], issues: PaintIssue[] = []) => {
    const shape = rect(properties);
    return readEffect(shape, new ShapeReader(shape), createPaintResolver({ onIssue: (issue) => issues.push(issue) }));
};

describe('readEffect', () => {
    it('should give no effect for none or an unset effect', () => {
        // Arrange
        const none = { effect: 'none', effectColor: '#000' };

        // Act
        const results = [effectOf({}), effectOf(none)];

        // Assert
        expect(results).toEqual([undefined, undefined]);
    });

    it("should take the theme's shadow colour for shadow and lift and its glow colour for glow", () => {
        // Arrange
        const effects = ['shadow', 'lift', 'glow'];

        // Act
        const results = effects.map((effect) => effectOf({ effect }));

        // Assert
        expect(results.map((result) => [result?.effect, result?.color.css, result?.look])).toEqual([
            ['shadow', 'var(--ui-diagram-depth-shadow)', EFFECT_LOOKS.shadow],
            ['lift', 'var(--ui-diagram-depth-shadow)', EFFECT_LOOKS.lift],
            ['glow', 'var(--ui-diagram-depth-glow)', EFFECT_LOOKS.glow]
        ]);
    });

    it('should use the effectColor given, and draw no effect for one that does not resolve, reported once', () => {
        // Arrange
        const issues: PaintIssue[] = [];

        // Act
        const literal = effectOf({ effect: 'glow', effectColor: 'rgb(255, 200, 0)' });
        const unknown = effectOf({ effect: 'shadow', effectColor: 'nowhere' }, issues);

        // Assert
        expect(literal?.color.css).toBe('rgb(255, 200, 0)');
        expect(unknown).toBeUndefined();
        expect(issues).toHaveLength(1);
        expect(issues[0]).toMatchObject({ path: `${PATH}.effectColor`, property: 'effectColor' });
    });

    it('should refuse an effect that is not one of the effects', () => {
        // Arrange
        const properties = { effect: 'sparkle' };

        // Act
        const read = () => effectOf(properties);

        // Assert
        expect(read).toThrow(Unusable);
    });
});

describe('readShading', () => {
    const shadingOf = (properties: ShapeTree['properties'], inherited: boolean, follows?: string[]): boolean => {
        const shape: ShapeTree = { ...rect(properties), ...(follows ? { follows } : {}) };
        return readShading(shape, new ShapeReader(shape), inherited);
    };

    it("should take a shape's own shading, else the one it inherits, and pass none down from a connector's group", () => {
        // Act
        const results = [
            shadingOf({ shading: 'depth' }, false),
            shadingOf({ shading: 'none' }, true),
            shadingOf({}, true),
            shadingOf({}, false),
            shadingOf({ shading: 'depth' }, true, ['a', 'b'])
        ];

        // Assert
        expect(results).toEqual([true, false, true, false, false]);
    });

    it('should refuse a shading that is not one of the shadings, and shade only closed shapes', () => {
        // Act
        const read = () => shadingOf({ shading: 'gloss' }, false);
        const kinds = (['rect', 'circle', 'ellipse', 'polygon', 'path', 'line', 'polyline', 'drawText', 'drawImage', 'connector'] as const).filter(isShadedKind);

        // Assert
        expect(read).toThrow(Unusable);
        expect(kinds).toEqual(['rect', 'circle', 'ellipse', 'polygon', 'path']);
    });
});
