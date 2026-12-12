import { describe, expect, it } from 'vitest';
import type { ShapeTree } from './tree.js';
import { VECTOR_SHAPE_KINDS, vectorShapes } from './vectorView.js';

const shape = (kind: ShapeTree['kind'], path: string, properties: ShapeTree['properties'] = {}, children: ShapeTree[] = [], clip?: ShapeTree): ShapeTree => ({
    kind,
    key: path.split('.').at(-1)!,
    path,
    properties,
    children,
    ...(clip === undefined ? {} : { clip })
});

describe('vectorShapes (stage 3 of the media design)', () => {
    it('should keep the nine vector shape kinds and leave out and list any other kind, in groups and clips too', () => {
        // Arrange
        const tree = [
            shape('path', '$.v.children.a', { d: 'M0 0L1 1' }),
            shape('drawImage', '$.v.children.pic', { src: 'x' }),
            shape('drawGroup', '$.v.children.g', {}, [shape('circle', '$.v.children.g.children.dot', { r: 2 }), shape('drawRepeat', '$.v.children.g.children.rows')], shape('drawImage', '$.v.children.g.clip'))
        ];

        // Act
        const { shapes, unknown } = vectorShapes(tree);

        // Assert
        expect(VECTOR_SHAPE_KINDS).toHaveLength(9);
        expect(shapes.map((kept) => kept.kind)).toEqual(['path', 'drawGroup']);
        expect(shapes[1]!.children.map((kept) => kept.kind)).toEqual(['circle']);
        expect(shapes[1]!.clip).toBeUndefined();
        expect(unknown).toEqual([
            { path: '$.v.children.pic', component: 'drawImage' },
            { path: '$.v.children.g.children.rows', component: 'drawRepeat' },
            { path: '$.v.children.g.clip', component: 'drawImage' }
        ]);
    });

    it('should strip interactive, draggable and animate from every shape and keep the rest', () => {
        // Arrange
        const inert = { interactive: true, draggable: true, animate: { spin: { property: 'rotate' } } };
        const tree = [shape('drawGroup', '$.v.children.g', { ...inert, x: 4 }, [shape('rect', '$.v.children.g.children.r', { ...inert, width: 3 })], shape('circle', '$.v.children.g.clip', { ...inert, r: 1 }))];

        // Act
        const { shapes } = vectorShapes(tree);

        // Assert
        expect(shapes[0]!.properties).toEqual({ x: 4 });
        expect(shapes[0]!.children[0]!.properties).toEqual({ width: 3 });
        expect(shapes[0]!.clip?.properties).toEqual({ r: 1 });
    });
});
