import { describe, expect, it } from 'vitest';
import { EFFECT_LOOKS, PATTERN_SIZE, isShadedKind, ownPainted, patternTile, readColors, readEffect, readPattern, readShading, rootOwn } from './effects.js';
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

describe('readColors', () => {
    it("should take a shape's own colors, else the one it inherits, and give a drawing own colours unless it says theme", () => {
        // Arrange
        const colorsOf = (properties: ShapeTree['properties'], inherited: boolean): boolean => readColors(new ShapeReader(rect(properties)), inherited);

        // Act
        const results = [colorsOf({ colors: 'own' }, false), colorsOf({ colors: 'theme' }, true), colorsOf({}, true), colorsOf({}, false)];
        const roots = [rootOwn(undefined), rootOwn('own'), rootOwn('theme')];

        // Assert
        expect(results).toEqual([true, false, true, false]);
        expect(roots).toEqual([true, true, false]);
        expect(() => colorsOf({ colors: 'mine' }, false)).toThrow(Unusable);
    });

    it('should paint ownFill, ownStroke and ownPatternColor in place of fill, stroke and patternColor where the shape gives them', () => {
        // Arrange
        const plain = rect({ fill: '{diagram.process.fill}', stroke: '{diagram.process.stroke}' });
        const own = rect({ fill: '{diagram.process.fill}', stroke: '{diagram.process.stroke}', ownFill: '#2563eb', ownPatternColor: '#ffffff', patternColor: '{diagram.process.stroke}' });

        // Act
        const painted = ownPainted(own);

        // Assert
        expect(ownPainted(plain)).toBe(plain);
        expect([painted.properties.fill, painted.properties.stroke, painted.properties.patternColor]).toEqual(['#2563eb', '{diagram.process.stroke}', '#ffffff']);
    });
});

describe('readPattern', () => {
    const patternOf = (properties: ShapeTree['properties'], kind: ShapeTree['kind'] = 'rect') => {
        const shape: ShapeTree = { ...rect(properties), kind };
        return readPattern(shape, new ShapeReader(shape), createPaintResolver({}));
    };

    it('should give a closed shape its pattern in its patternColor, else its stroke, at its size or the default', () => {
        // Act
        const dots = patternOf({ pattern: 'dots', patternColor: '#ffffff', stroke: '#000000' });
        const stripes = patternOf({ pattern: 'stripes', stroke: '#dc2626', patternSize: 10 });

        // Assert
        expect([dots?.pattern, dots?.size, dots?.color.css, dots?.tile]).toEqual(['dots', PATTERN_SIZE, '#ffffff', patternTile('dots', PATTERN_SIZE)]);
        expect([stripes?.size, stripes?.color.css]).toEqual([10, '#dc2626']);
    });

    it('should draw no pattern for none, a line, no colour or a transparent one, and refuse one not in the list', () => {
        // Act
        const none = [patternOf({ pattern: 'none', stroke: '#000000' }), patternOf({ pattern: 'dots', stroke: '#000000' }, 'line'), patternOf({ pattern: 'dots' }), patternOf({ pattern: 'grid', patternColor: 'transparent' })];

        // Assert
        expect(none).toEqual([undefined, undefined, undefined, undefined]);
        expect(() => patternOf({ pattern: 'zigzag', stroke: '#000000' })).toThrow(Unusable);
    });

    it('should give each pattern a closed tile path within its tile', () => {
        // Act
        const tiles = (['dots', 'stripes', 'checks', 'grid'] as const).map((pattern) => patternTile(pattern, 8));
        const numbers = tiles.flatMap((tile) => [...tile.matchAll(/-?\d+(?:\.\d+)?/g)].map((match) => Number(match[0])));

        // Assert
        expect(tiles.every((tile) => tile.startsWith('M ') && tile.endsWith('Z'))).toBe(true);
        expect(numbers.every((value) => value >= 0 && value <= 8)).toBe(true);
    });
});
