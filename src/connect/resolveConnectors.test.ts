import { anchorsOf, findTree, keyPathOf, obstaclesOf } from './endpoints.js';
import { resolveConnectors, resolveDiagram } from './resolveConnectors.js';
import type { ShapeKind, ShapeTree } from '../drawing/tree.js';

const ROOT = '$.app.children.map.children';

const node = (kind: ShapeKind, key: string, properties: ShapeTree['properties'], children: ShapeTree[] = [], path = `${ROOT}.${key}`): ShapeTree => ({ kind, key, path, properties, children });

/** A diagram shape as the universal org builds it: a 40 × 20 box centred on its origin, anchors on its body */
const box = (key: string, x: number, y: number, scale: number | [number, number] = 1, path = `${ROOT}.${key}`): ShapeTree =>
    node('drawGroup', key, { x, y }, [
        node('drawGroup', 'body', { scale, anchors: { n: [0, -10], e: [20, 0], s: [0, 10], w: [-20, 0], slant: [20, 10, 45] } }, [node('rect', 'outline', { x: -20, y: -10, width: 40, height: 20 }, [], `${path}.children.body.children.outline`)], `${path}.children.body`)
    ], path);

const connector = (key: string, properties: ShapeTree['properties']): ShapeTree => node('connector', key, properties);

/** The path data of the line a connector was drawn as */
const lineOf = (shapes: readonly ShapeTree[], key: string): string => {
    const group = shapes.find((shape) => shape.key === key);
    return group?.children.find((child) => child.key === 'line')?.properties.d as string;
};

describe('connector endpoints', () => {
    it('should find shapes by key path, with or without children', () => {
        // Arrange
        const pool = node('drawGroup', 'pool', {}, [box('task', 0, 0, 1, `${ROOT}.pool.children.task`)]);
        const shapes = [pool];

        // Act
        const found = [findTree(shapes, 'pool.children.task')?.path, findTree(shapes, 'pool.task')?.path, findTree(shapes, 'pool.nothing')];

        // Assert
        expect(found).toEqual([`${ROOT}.pool.children.task`, `${ROOT}.pool.children.task`, undefined]);
        expect(keyPathOf(shapes, `${ROOT}.pool.children.task`)).toBe('pool.children.task');
    });

    it('should carry a shape body scale and position into its anchors, with the side each faces', () => {
        // Arrange
        const shapes = [box('a', 100, 50, [2, 1])];

        // Act
        const { anchors, implicit } = anchorsOf(shapes, `${ROOT}.a`);

        // Assert
        expect(implicit).toBe(false);
        expect(anchors.find((anchor) => anchor.name === 'e')).toMatchObject({ point: [140, 50], side: 'e' });
        expect(anchors.find((anchor) => anchor.name === 'n')).toMatchObject({ point: [100, 40], side: 'n' });
        const slant = anchors.find((anchor) => anchor.name === 'slant');
        expect(slant?.point).toEqual([140, 60]);
        expect(slant?.direction[0]).toBeGreaterThan(0);
        expect(slant?.direction[1]).toBeGreaterThan(0);
    });

    it('should give a shape with no anchors the midpoints of its sides', () => {
        // Arrange
        const shapes = [node('rect', 'r', { x: 0, y: 0, width: 10, height: 20 })];

        // Act
        const { anchors, implicit } = anchorsOf(shapes, `${ROOT}.r`);

        // Assert
        expect(implicit).toBe(true);
        expect(anchors.map((anchor) => [anchor.name, anchor.point])).toEqual([
            ['n', [5, 0]],
            ['e', [10, 10]],
            ['s', [5, 20]],
            ['w', [0, 10]]
        ]);
    });

    it('should take a diagram shape whole as an obstacle and leave lines out', () => {
        // Arrange
        const shapes = [box('a', 0, 0), node('line', 'l', { points: [[0, 0], [9, 9]] }), connector('c', { from: 'a', to: [50, 0] })];

        // Act
        const obstacles = obstaclesOf(shapes);

        // Assert
        expect(obstacles).toEqual([{ path: `${ROOT}.a`, box: { x: -20, y: -10, width: 40, height: 20 } }]);
    });
});

describe('resolveConnectors', () => {
    it('should join two shapes straight between the anchors that face each other, with a filled arrow by default', () => {
        // Arrange
        const shapes = [box('a', 0, 0), box('b', 200, 0), connector('c', { from: 'a', to: 'b' })];

        // Act
        const { shapes: drawn, issues } = resolveConnectors(shapes);

        // Assert
        expect(issues).toEqual([]);
        const group = drawn[2] as ShapeTree;
        expect(group.kind).toBe('drawGroup');
        expect(group.follows).toEqual([`${ROOT}.a`, `${ROOT}.b`]);
        expect(group.ends).toEqual([
            [20, 0],
            [180, 0]
        ]);
        expect(lineOf(drawn, 'c')).toBe('M 20 0 L 168 0');
        expect(group.children.map((child) => child.key)).toEqual(['line', 'end']);
    });

    it('should use the named anchors and draw no end for none', () => {
        // Arrange
        const shapes = [box('a', 0, 0), box('b', 200, 0), connector('c', { from: 'a', fromAnchor: 's', to: 'b', toAnchor: 's', end: 'none' })];

        // Act
        const { shapes: drawn } = resolveConnectors(shapes);

        // Assert
        expect(lineOf(drawn, 'c')).toBe('M 0 10 L 200 10');
        expect((drawn[2] as ShapeTree).children.map((child) => child.key)).toEqual(['line']);
    });

    it('should route orthogonally round a shape in the way', () => {
        // Arrange
        const shapes = [box('a', 0, 0), box('wall', 100, 0, [1, 4]), box('b', 200, 0), connector('c', { from: 'a', fromAnchor: 'e', to: 'b', toAnchor: 'w', route: 'orthogonal', end: 'none' })];

        // Act
        const { shapes: drawn } = resolveConnectors(shapes);

        // Assert
        const d = lineOf(drawn, 'c');
        const points = [...d.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((match) => [Number(match[1]), Number(match[2])]);
        expect(points[0]).toEqual([20, 0]);
        expect(points[points.length - 1]).toEqual([180, 0]);
        for (let index = 1; index < points.length; index++) {
            const [ax, ay] = points[index - 1] as number[];
            const [bx, by] = points[index] as number[];
            expect(ax === bx || ay === by).toBe(true);
        }
        expect(points.some(([, y]) => Math.abs(y as number) > 40)).toBe(true);
    });

    it('should draw a curve and a label at the middle', () => {
        // Arrange
        const shapes = [box('a', 0, 0), box('b', 200, 100), connector('c', { from: 'a', to: 'b', route: 'curved', _label: 'yes' })];

        // Act
        const { shapes: drawn } = resolveConnectors(shapes);

        // Assert
        expect(lineOf(drawn, 'c')).toMatch(/^M [\d.]+ [\d.]+ C /);
        const label = (drawn[2] as ShapeTree).children.find((child) => child.key === 'label');
        expect(label?.children.map((child) => child.kind)).toEqual(['rect', 'drawText']);
        expect(label?.children[1]?.properties._text).toBe('yes');
    });

    it('should leave out a connector whose end names no shape and say why', () => {
        // Arrange
        const shapes = [box('a', 0, 0), connector('c', { from: 'a', to: 'nowhere' })];

        // Act
        const { shapes: drawn, issues } = resolveConnectors(shapes);

        // Assert
        expect(issues).toEqual([{ code: 'SUI-RUN-DRAW', path: `${ROOT}.c`, reason: 'property "to" names no shape of the drawing, so the connector is not drawn' }]);
        expect((drawn[1] as ShapeTree).properties.hidden).toBe(true);
    });

    it('should give back the same tree when it has no connectors', () => {
        // Arrange
        const shapes = [box('a', 0, 0)];

        // Act
        const result = resolveDiagram(shapes);

        // Assert
        expect(result.shapes).toBe(shapes);
    });

    it('should draw a connector in a moved group in that group\'s coordinates', () => {
        // Arrange
        const group = node('drawGroup', 'g', { x: 1000, y: 0 }, [node('connector', 'c', { from: [1000, 0], to: [1100, 0], end: 'none' }, [], `${ROOT}.g.children.c`)]);

        // Act
        const { shapes: drawn } = resolveConnectors([group]);

        // Assert
        expect((drawn[0] as ShapeTree).children[0]?.children[0]?.properties.d).toBe('M 0 0 L 100 0');
    });
});
