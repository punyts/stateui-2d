import { arrangedPositions, arrangeShapes, readArrangement } from './arrange.js';
import type { ShapeKind, ShapeTree } from '../drawing/tree.js';

const ROOT = '$.app.children.map.children';

const node = (kind: ShapeKind, key: string, properties: ShapeTree['properties'], children: ShapeTree[] = [], path = `${ROOT}.g.children.${key}`): ShapeTree => ({ kind, key, path, properties, children });

const square = (key: string): ShapeTree => node('rect', key, { width: 40, height: 20, interactive: true, draggable: 'both' });

/** A group arranging a → b and a → c */
const group = (arrange: ShapeTree['properties']['arrange']): ShapeTree =>
    node('drawGroup', 'g', { arrange }, [square('a'), square('b'), square('c'), node('connector', 'ab', { from: 'g.a', to: 'g.b' }), node('connector', 'ac', { from: 'g.a', to: 'g.c' })], `${ROOT}.g`);

describe('arrangeShapes', () => {
    it("should place a rotated rect and a scaled repeat's copies by their bounds in the group", () => {
        // Arrange: a rect turned a quarter about its own corner, and a repeat at x 100 doubling its copies
        const turned = node('rect', 'a', { width: 40, height: 20, rotate: 90, origin: [0, 0] });
        const copy = node('rect', 'one', { width: 10, height: 10 }, [], `${ROOT}.g.children.r.rows.one`);
        const repeat = node('drawRepeat', 'r', { x: 100, scale: 2, origin: [0, 0] }, [copy]);
        const shapes = [node('drawGroup', 'g', { arrange: { kind: 'grid', columns: 2, gap: 10 } }, [turned, repeat], `${ROOT}.g`)];

        // Act
        const positions = arrangedPositions(shapes, shapes[0] as ShapeTree, { kind: 'grid', columns: 2, gap: 10, direction: 'down' });

        // Assert: the turned rect's box (20 wide) starts at 0, its own y -20 under the quarter turn; the copy's box (20 wide in the group) at 30, its own 30 - 100 halved, and centred in the 40-high row
        expect(positions.get(`${ROOT}.g.children.a`)).toEqual({ x: 0, y: -20 });
        expect(positions.get(`${ROOT}.g.children.r.rows.one`)).toEqual({ x: -35, y: 5 });
    });

    it('should read only the kinds it knows, with the defaults of each', () => {
        // Act
        const read = [readArrangement({ kind: 'layered' }), readArrangement({ kind: 'tree' }), readArrangement({ kind: 'spiral' }), readArrangement('layered')];

        // Assert
        expect(read).toEqual([{ kind: 'layered', direction: 'down' }, { kind: 'tree', direction: 'right' }, undefined, undefined]);
    });

    it('should place a layered group in layers along its direction and take draggable away', () => {
        // Arrange
        const shapes = [group({ kind: 'layered', direction: 'down', layerGap: 40 })];

        // Act
        const [arranged] = arrangeShapes(shapes) as [ShapeTree];

        // Assert
        const [a, b, c] = arranged.children as [ShapeTree, ShapeTree, ShapeTree];
        expect(a.properties.y).toBe(0);
        expect(b.properties.y).toBe(60);
        expect(c.properties.y).toBe(60);
        expect(b.properties.x).not.toBe(c.properties.x);
        expect(a.properties.draggable).toBeUndefined();
    });

    it('should tell the connectors of a layered group which sides face along it', () => {
        // Arrange
        const shapes = [group({ kind: 'layered', direction: 'right' })];

        // Act
        const [arranged] = arrangeShapes(shapes) as [ShapeTree];

        // Assert
        expect(arranged.children[3]?.properties).toMatchObject({ preferFrom: 'e', preferTo: 'w' });
    });

    it('should give the positions the arrange command writes', () => {
        // Arrange
        const shapes = [group({ kind: 'grid', columns: 2, gap: 10 })];

        // Act
        const positions = arrangedPositions(shapes, shapes[0] as ShapeTree, { kind: 'grid', direction: 'down', columns: 2, gap: 10 });

        // Assert
        expect([...positions.values()]).toEqual([
            { x: 0, y: 0 },
            { x: 50, y: 0 },
            { x: 0, y: 30 }
        ]);
    });

    it('should give back the same tree when no group arranges', () => {
        // Arrange
        const shapes = [square('a')];

        // Act
        const result = arrangeShapes(shapes);

        // Assert
        expect(result).toBe(shapes);
    });
});
