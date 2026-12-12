import { describe, expect, it } from 'vitest';
import { circle, grid, layered } from './layered.js';
import type { LayoutEdge, LayoutItem } from './layered.js';

const box = (id: string, width = 100, height = 40): LayoutItem => ({ id, width, height });

const edge = (from: string, to: string): LayoutEdge => ({ from, to });

const at = (places: Map<string, { x: number; y: number }>, id: string) => {
    const found = places.get(id);
    if (found === undefined) throw new Error(`no place for ${id}`);
    return found;
};

describe('layered', () => {
    it('should stack a chain in layers from the top, one under the other', () => {
        // Arrange
        const items = [box('a'), box('b'), box('c')];

        // Act
        const places = layered(items, [edge('a', 'b'), edge('b', 'c')]);

        // Assert
        expect([...places.keys()]).toEqual(['a', 'b', 'c']);
        expect(at(places, 'a')).toEqual({ x: 0, y: 0 });
        expect(at(places, 'b')).toEqual({ x: 0, y: 40 + 48 });
        expect(at(places, 'c')).toEqual({ x: 0, y: 2 * (40 + 48) });
    });

    it('should lay out a diamond without crossings, the join centred under its two parents', () => {
        // Arrange
        const items = [box('top'), box('left'), box('right'), box('join')];
        const edges = [edge('top', 'left'), edge('top', 'right'), edge('left', 'join'), edge('right', 'join')];

        // Act
        const places = layered(items, edges);

        // Assert
        expect(at(places, 'left').y).toBe(at(places, 'right').y);
        expect(at(places, 'right').x - at(places, 'left').x).toBe(100 + 24);
        expect(at(places, 'join').x).toBeCloseTo((at(places, 'left').x + at(places, 'right').x) / 2);
        expect(at(places, 'top').x).toBeCloseTo(at(places, 'join').x);
        expect(Math.min(...[...places.values()].map((place) => place.x))).toBeCloseTo(0);
    });

    it('should still layer a cycle by reversing its back edge', () => {
        // Arrange
        const items = [box('a'), box('b'), box('c')];
        const edges = [edge('a', 'b'), edge('b', 'c'), edge('c', 'a')];

        // Act
        const places = layered(items, edges);

        // Assert
        expect(at(places, 'a').y).toBe(0);
        expect(at(places, 'b').y).toBe(88);
        expect(at(places, 'c').y).toBe(176);
    });

    it('should map the layers to each direction, up and left mirroring down and right', () => {
        // Arrange
        const items = [box('a', 100, 40), box('b', 100, 40)];
        const edges = [edge('a', 'b')];

        // Act
        const down = layered(items, edges, { direction: 'down' });
        const up = layered(items, edges, { direction: 'up' });
        const right = layered(items, edges, { direction: 'right' });
        const left = layered(items, edges, { direction: 'left' });

        // Assert
        expect([at(down, 'a'), at(down, 'b')]).toEqual([{ x: 0, y: 0 }, { x: 0, y: 88 }]);
        expect([at(up, 'a'), at(up, 'b')]).toEqual([{ x: 0, y: 88 }, { x: 0, y: 0 }]);
        expect([at(right, 'a'), at(right, 'b')]).toEqual([{ x: 0, y: 0 }, { x: 148, y: 0 }]);
        expect([at(left, 'a'), at(left, 'b')]).toEqual([{ x: 148, y: 0 }, { x: 0, y: 0 }]);
    });

    it('should give nothing for no items', () => {
        // Arrange
        const items: LayoutItem[] = [];

        // Act
        const places = layered(items, [edge('a', 'b')]);

        // Assert
        expect(places.size).toBe(0);
    });

    it('should ignore unknown ids and self-loops and put items without edges side by side in layer 0', () => {
        // Arrange
        const items = [box('a'), box('b', 60, 20)];

        // Act
        const places = layered(items, [edge('a', 'a'), edge('a', 'ghost')]);

        // Assert
        expect(at(places, 'a')).toEqual({ x: 0, y: 0 });
        expect(at(places, 'b')).toEqual({ x: 124, y: 10 });
    });

    it('should centre items of different depths on their layer\'s centre line', () => {
        // Arrange
        const items = [box('root', 100, 20), box('tall', 50, 80), box('short', 50, 20)];

        // Act
        const places = layered(items, [edge('root', 'tall'), edge('root', 'short')]);

        // Assert
        expect(at(places, 'tall').y).toBe(20 + 48);
        expect(at(places, 'short').y).toBe(20 + 48 + 30);
    });

    it('should reorder a layer to remove a crossing', () => {
        // Arrange
        const items = [box('a'), box('b'), box('c'), box('d')];

        // Act
        const places = layered(items, [edge('a', 'd'), edge('b', 'c')]);

        // Assert
        expect(at(places, 'a').x).toBeLessThan(at(places, 'b').x);
        expect(at(places, 'd').x).toBeLessThan(at(places, 'c').x);
    });

    it('should route a long edge through the layers without overlapping items of a layer', () => {
        // Arrange
        const items = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id) => box(id));
        const edges = [edge('a', 'b'), edge('b', 'c'), edge('a', 'c'), edge('a', 'd'), edge('d', 'e'), edge('e', 'c'), edge('f', 'g'), edge('g', 'a')];

        // Act
        const places = [...layered(items, edges).values()];

        // Assert
        for (const one of places) {
            for (const other of places) {
                if (one === other || one.y !== other.y) continue;
                expect(Math.abs(one.x - other.x)).toBeGreaterThanOrEqual(100 + 24 - 1e-9);
            }
        }
    });

    it('should lay disconnected components out side by side', () => {
        // Arrange
        const items = [box('a'), box('b'), box('c'), box('d')];

        // Act
        const places = layered(items, [edge('a', 'b'), edge('c', 'd')]);

        // Assert
        expect(at(places, 'a').x).toBe(0);
        expect(at(places, 'b').x).toBe(0);
        expect(at(places, 'c').x).toBe(124);
        expect(at(places, 'd').x).toBe(124);
    });

    it('should give equal outputs for equal inputs', () => {
        // Arrange
        const items = Array.from({ length: 20 }, (_, n) => box(`n${n}`, 40 + (n % 3) * 10, 20 + (n % 4) * 5));
        const edges = Array.from({ length: 30 }, (_, n) => edge(`n${(n * 7) % 20}`, `n${(n * 11 + 3) % 20}`));

        // Act
        const first = layered(items, edges, { direction: 'right' });
        const second = layered(items.map((item) => ({ ...item })), edges.map((one) => ({ ...one })), { direction: 'right' });

        // Assert
        expect([...second.entries()]).toEqual([...first.entries()]);
    });
});

describe('grid', () => {
    it('should make each column as wide as its widest item and centre items in their cells', () => {
        // Arrange
        const items = [box('a', 100, 40), box('b', 60, 20), box('c', 80, 40), box('d', 40, 60), box('e', 100, 20)];

        // Act
        const places = grid(items, { gap: 10 });

        // Assert
        expect(at(places, 'a')).toEqual({ x: 0, y: 0 });
        expect(at(places, 'b')).toEqual({ x: 110 + 20, y: 10 });
        expect(at(places, 'c')).toEqual({ x: 220, y: 0 });
        expect(at(places, 'd')).toEqual({ x: 30, y: 50 });
        expect(at(places, 'e')).toEqual({ x: 110, y: 50 + 20 });
    });

    it('should take the number of columns from the options', () => {
        // Arrange
        const items = [box('a'), box('b'), box('c')];

        // Act
        const places = grid(items, { columns: 1 });

        // Assert
        expect([...places.values()]).toEqual([{ x: 0, y: 0 }, { x: 0, y: 64 }, { x: 0, y: 128 }]);
    });
});

describe('circle', () => {
    it('should put a single item at 0, 0', () => {
        // Arrange
        const items = [box('only')];

        // Act
        const places = circle(items);

        // Assert
        expect(at(places, 'only')).toEqual({ x: 0, y: 0 });
    });

    it('should start at the top, go clockwise, and keep neighbours apart', () => {
        // Arrange
        const items = [box('a', 10, 10), box('b', 10, 10), box('c', 10, 10), box('d', 10, 10)];
        const diagonal = Math.hypot(10, 10);

        // Act
        const places = circle(items, { gap: 24 });

        // Assert
        const radius = (diagonal + 24) / (2 * Math.sin(Math.PI / 4));
        expect(at(places, 'a').y).toBeCloseTo(0);
        expect(at(places, 'a').x).toBeCloseTo(radius);
        expect(at(places, 'b').x).toBeCloseTo(2 * radius);
        expect(at(places, 'b').y).toBeCloseTo(radius);
        expect(at(places, 'd').x).toBeCloseTo(0);
        const ab = Math.hypot(at(places, 'b').x - at(places, 'a').x, at(places, 'b').y - at(places, 'a').y);
        expect(ab).toBeGreaterThanOrEqual(diagonal + 24 - 1e-9);
    });

    it('should make the radius at least the largest diagonal', () => {
        // Arrange
        const items = [box('a', 300, 400), box('b', 10, 10)];

        // Act
        const places = circle(items, { gap: 0 });

        // Assert
        const centreA = at(places, 'a').y + 200;
        const centreB = at(places, 'b').y + 5;
        expect(centreB - centreA).toBeCloseTo(2 * 500);
    });
});
