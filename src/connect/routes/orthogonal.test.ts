import { describe, expect, it } from 'vitest';
import { createOrthogonalRouter, elbow, nudge } from './orthogonal.js';
import type { Box, Point } from './orthogonal.js';

const none = new Set<number>();

const orthogonal = (route: readonly Point[]): boolean =>
    route.every((point, at) => at === 0 || point[0] === route[at - 1][0] || point[1] === route[at - 1][1]);

/** Whether some segment of the route passes strictly through the box's inside */
const crosses = (route: readonly Point[], box: Box): boolean =>
    route.some((point, at) => {
        if (at === 0) return false;
        const [ax, ay] = route[at - 1];
        const [bx, by] = point;
        const left = Math.min(ax, bx);
        const right = Math.max(ax, bx);
        const top = Math.min(ay, by);
        const bottom = Math.max(ay, by);
        const xIn = ax === bx ? ax > box.x && ax < box.x + box.width : left < box.x + box.width && right > box.x;
        const yIn = ay === by ? ay > box.y && ay < box.y + box.height : top < box.y + box.height && bottom > box.y;
        return xIn && yIn;
    });

const onRoute = (route: readonly Point[], target: Point): boolean =>
    route.some((point, at) => {
        if (at === 0) return false;
        const [ax, ay] = route[at - 1];
        const [bx, by] = point;
        return target[0] >= Math.min(ax, bx) && target[0] <= Math.max(ax, bx) && target[1] >= Math.min(ay, by) && target[1] <= Math.max(ay, by);
    });

describe('createOrthogonalRouter', () => {
    it('should go straight between two facing ends with no obstacles', () => {
        // Arrange
        const router = createOrthogonalRouter([]);

        // Act
        const route = router.route({ point: [0, 0], side: 'e' }, { point: [100, 0], side: 'w' }, none);

        // Assert
        expect(route).toEqual([[0, 0], [100, 0]]);
    });

    it('should go round an obstacle between the ends', () => {
        // Arrange
        const wall: Box = { x: 40, y: -20, width: 20, height: 40 };
        const router = createOrthogonalRouter([wall]);

        // Act
        const route = router.route({ point: [0, 0], side: 'e' }, { point: [100, 0], side: 'w' }, none);

        // Assert
        expect(route).toBeDefined();
        expect(orthogonal(route ?? [])).toBe(true);
        expect(crosses(route ?? [], wall)).toBe(false);
        expect(route?.[0]).toEqual([0, 0]);
        expect(route?.[route.length - 1]).toEqual([100, 0]);
        expect(route).toHaveLength(6);
    });

    it('should leave east and come into a north end from above', () => {
        // Arrange
        const router = createOrthogonalRouter([{ x: 80, y: 100, width: 40, height: 40 }]);

        // Act
        const route = router.route({ point: [0, 0], side: 'e' }, { point: [100, 100], side: 'n' }, none);

        // Assert
        expect(route).toEqual([[0, 0], [100, 0], [100, 100]]);
    });

    it('should ignore passable obstacles, so an end may sit inside its own shape', () => {
        // Arrange
        const shape: Box = { x: 0, y: -20, width: 40, height: 40 };
        const router = createOrthogonalRouter([shape]);
        const from = { point: [20, 0] as Point, side: 'e' as const };
        const to = { point: [200, 0] as Point, side: 'w' as const };

        // Act
        const blocked = router.route(from, to, none);
        const passing = router.route(from, to, new Set([0]));

        // Assert
        expect(blocked).toBeUndefined();
        expect(passing).toEqual([[20, 0], [200, 0]]);
    });

    it('should pass through waypoints in order', () => {
        // Arrange
        const router = createOrthogonalRouter([]);
        const waypoints: Point[] = [[50, 50], [80, -40]];

        // Act
        const route = router.route({ point: [0, 0], side: 'e' }, { point: [150, 0], side: 'w' }, none, waypoints) ?? [];

        // Assert
        expect(orthogonal(route)).toBe(true);
        expect(onRoute(route, [50, 50])).toBe(true);
        expect(onRoute(route, [80, -40])).toBe(true);
        const first = route.findIndex((point, at) => at > 0 && onRoute([route[at - 1], point], [50, 50]));
        const second = route.findIndex((point, at) => at > 0 && onRoute([route[at - 1], point], [80, -40]));
        expect(first).toBeLessThan(second);
    });

    it('should give undefined when an end is walled in', () => {
        // Arrange
        const walls: Box[] = [
            { x: -50, y: -50, width: 100, height: 10 },
            { x: -50, y: 40, width: 100, height: 10 },
            { x: -50, y: -50, width: 10, height: 100 },
            { x: 40, y: -50, width: 10, height: 100 }
        ];
        const router = createOrthogonalRouter(walls);

        // Act
        const route = router.route({ point: [0, 0], side: 'e' }, { point: [200, 0], side: 'w' }, none);

        // Assert
        expect(route).toBeUndefined();
    });

    it('should keep every route orthogonal and clear of a field of obstacles', () => {
        // Arrange
        const boxes: Box[] = [];
        for (let row = 0; row < 10; row++) {
            for (let column = 0; column < 10; column++) boxes.push({ x: column * 100 + 30, y: row * 100 + 30, width: 40, height: 40 });
        }
        const router = createOrthogonalRouter(boxes);
        const ends: [Point, Point][] = [[[0, 0], [1000, 1000]], [[0, 500], [1000, 0]], [[500, 0], [500, 1000]]];

        // Act
        const routes = ends.map(([a, b]) => router.route({ point: a, side: 's' }, { point: b, side: 'n' }, none));

        // Assert
        for (const route of routes) {
            expect(route).toBeDefined();
            expect(orthogonal(route ?? [])).toBe(true);
            expect(boxes.some((box) => crosses(route ?? [], box))).toBe(false);
        }
    });

    it('should give equal routes for equal inputs', () => {
        // Arrange
        const boxes: Box[] = [{ x: 40, y: -20, width: 20, height: 40 }, { x: 0, y: 60, width: 200, height: 10 }];

        // Act
        const first = createOrthogonalRouter(boxes).route({ point: [0, 0], side: 's' }, { point: [100, 100], side: 'n' }, none);
        const second = createOrthogonalRouter(boxes).route({ point: [0, 0], side: 's' }, { point: [100, 100], side: 'n' }, none);

        // Assert
        expect(second).toEqual(first);
    });
});

describe('elbow', () => {
    it('should bend once from a level side into an upright one', () => {
        // Arrange
        const from = { point: [0, 0] as Point, side: 'e' as const };

        // Act
        const route = elbow(from, { point: [100, 100], side: 'n' });

        // Assert
        expect(route).toEqual([[0, 0], [100, 0], [100, 100]]);
    });

    it('should bend twice halfway between facing level sides', () => {
        // Arrange
        const from = { point: [0, 0] as Point, side: 'e' as const };

        // Act
        const route = elbow(from, { point: [100, 50], side: 'w' });

        // Assert
        expect(route).toEqual([[0, 0], [50, 0], [50, 50], [100, 50]]);
    });

    it('should go out past both ends when they face the same way', () => {
        // Arrange
        const from = { point: [0, 0] as Point, side: 's' as const };

        // Act
        const route = elbow(from, { point: [100, 40], side: 's' }, 10);

        // Assert
        expect(route).toEqual([[0, 0], [0, 50], [100, 50], [100, 40]]);
        expect(orthogonal(route)).toBe(true);
    });
});

describe('nudge', () => {
    it('should spread two overlapping parallel segments apart, centred on their line', () => {
        // Arrange
        const routes: Point[][] = [
            [[0, 0], [0, 10], [100, 10], [100, 20]],
            [[10, 0], [10, 10], [90, 10], [90, 20]]
        ];

        // Act
        const nudged = nudge(routes, 4);

        // Assert
        expect(nudged).toEqual([
            [[0, 0], [0, 8], [100, 8], [100, 20]],
            [[10, 0], [10, 12], [90, 12], [90, 20]]
        ]);
        expect(nudged.every(orthogonal)).toBe(true);
    });

    it('should leave segments that do not overlap and first and last segments where they are', () => {
        // Arrange
        const routes: Point[][] = [
            [[0, 0], [50, 0], [50, 50], [100, 50]],
            [[0, 0], [40, 0], [40, 30], [60, 30], [60, 100]],
            [[0, 200], [0, 210], [30, 210], [30, 220]],
            [[40, 200], [40, 210], [70, 210], [70, 220]]
        ];

        // Act
        const nudged = nudge(routes, 4);

        // Assert
        expect(nudged).toEqual(routes);
    });
});
