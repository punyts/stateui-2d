import { guideShapes, nearestAnchor, readSnap, snapMove } from './snap.js';
import type { ShapeKind, ShapeTree } from './tree.js';

const ROOT = '$.app.children.map.children';

const node = (kind: ShapeKind, key: string, properties: ShapeTree['properties']): ShapeTree => ({ kind, key, path: `${ROOT}.${key}`, properties, children: [] });

describe('snap', () => {
    it('should read a grid and shape alignment, and nothing from a value that asks for neither', () => {
        // Act
        const read = [readSnap({ grid: 10 }), readSnap({ shapes: true }), readSnap({ grid: 0 }), readSnap(true)];

        // Assert
        expect(read).toEqual([{ grid: 10, shapes: false }, { shapes: true }, undefined, undefined]);
    });

    it('should round a move to the grid', () => {
        // Arrange
        const shapes = [node('rect', 'a', { x: 13, y: 27, width: 10, height: 10 })];

        // Act
        const { values, guides } = snapMove(shapes, `${ROOT}.a`, { x: 13, y: 27 }, { grid: 10, shapes: false }, 6);

        // Assert
        expect(values).toEqual({ x: 10, y: 30 });
        expect(guides).toEqual([]);
    });

    it("should land the shape on the grid in drawing units under a scaled parent", () => {
        // Arrange: the parent doubles, so its own 6 is 12 drawing units and the grid line 10 is its own 5
        const parent: ShapeTree = { kind: 'drawGroup', key: 'g', path: `${ROOT}.g`, properties: { scale: 2, origin: [0, 0] }, children: [{ kind: 'rect', key: 'a', path: `${ROOT}.g.children.a`, properties: { x: 6, y: 6, width: 2, height: 2 }, children: [] }] };

        // Act
        const { values } = snapMove([parent], `${ROOT}.g.children.a`, { x: 6, y: 6 }, { grid: 10, shapes: false }, 6, [2, 0, 0, 2, 0, 0]);

        // Assert
        expect(values).toEqual({ x: 5, y: 5 });
    });

    it('should align with another shape before the grid and give a guide', () => {
        // Arrange
        const shapes = [node('rect', 'a', { x: 101, y: 0, width: 10, height: 10 }), node('rect', 'b', { x: 100, y: 50, width: 10, height: 10 })];

        // Act
        const { values, guides } = snapMove(shapes, `${ROOT}.a`, { x: 101, y: 0 }, { grid: 7, shapes: true }, 6);

        // Assert
        expect(values.x).toBe(100);
        expect(guides).toEqual([{ from: [100, 0], to: [100, 60] }]);
    });

    it('should find the nearest anchor of a shape within reach', () => {
        // Arrange
        const shapes = [node('rect', 'a', { x: 0, y: 0, width: 20, height: 20 })];

        // Act
        const near = nearestAnchor(shapes, [22, 9], 12);
        const far = nearestAnchor(shapes, [60, 9], 12);

        // Assert
        expect(near).toEqual({ shape: 'a', anchor: 'e', point: [20, 10] });
        expect(far).toBeUndefined();
    });

    it('should draw guides as dashed accent lines', () => {
        // Act
        const [line] = guideShapes([{ from: [0, 0], to: [0, 10] }], 1);

        // Assert
        expect(line).toMatchObject({ kind: 'line', path: '#guide.0', properties: { stroke: '{color.accent.base}', dash: [4, 4] } });
    });
});
