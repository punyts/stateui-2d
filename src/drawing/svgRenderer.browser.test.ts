import { afterEach, describe, expect, it } from 'vitest';
import type { JsonObject, JsonValue } from '@punyts/stateui-app/core';
import { createDrawingRenderer } from './render.js';
import type { DrawingIssue, DrawingRenderer } from './render.js';
import './svgRenderer.js';
import { readShapeTree } from './tree.js';
import type { ShapeTree } from './tree.js';

const ROOT = '$.app.children';

const treeOf = (children: JsonObject): readonly ShapeTree[] => readShapeTree(children, ROOT).shapes;

function make(properties: Record<string, JsonValue> = {}): { target: HTMLElement; renderer: DrawingRenderer; issues: DrawingIssue[] } {
    const target = document.body.appendChild(document.createElement('div'));
    const issues: DrawingIssue[] = [];
    const renderer = createDrawingRenderer(target, {
        renderer: 'svg',
        path: '$.app',
        reducedMotion: () => false,
        readProperty: (name) => properties[name],
        onEvent: () => undefined,
        onIssue: (issue) => issues.push(issue)
    });
    return { target, renderer, issues };
}

describe('createSvgRenderer in Chromium', () => {
    afterEach(() => {
        document.body.replaceChildren();
    });

    it('should give the element of a shape, hit the topmost interactive shape and give bounds as geometry does', () => {
        // Arrange
        const { renderer } = make();

        // Act
        renderer.update(
            treeOf({
                back: { component: 'rect', x: 0, y: 0, width: 50, height: 50, interactive: true },
                front: { component: 'circle', cx: 25, cy: 25, r: 10, interactive: true }
            })
        );

        // Assert
        expect(renderer.elementOf(`${ROOT}.front`)?.localName).toBe('circle');
        expect(renderer.hit(25, 25)?.key).toBe('front');
        expect(renderer.hit(2, 2)?.key).toBe('back');
        expect(renderer.boundsOf(`${ROOT}.front`)).toEqual({ x: 15, y: 15, width: 20, height: 20 });
    });

    it('should write the attrs of a feeder as given, and only the allowed ones', () => {
        // Arrange
        const { renderer } = make();
        const [shape] = treeOf({ bar: { component: 'rect', width: 5, height: 5 } });

        // Act
        renderer.update([{ ...shape!, attrs: { class: 'mark s1', 'data-point': '3', style: 'fill: red', onclick: 'x()' } }]);

        // Assert
        const element = renderer.elementOf(`${ROOT}.bar`)!;
        expect(element.getAttribute('class')).toBe('mark s1');
        expect(element.getAttribute('data-point')).toBe('3');
        expect(element.hasAttribute('style')).toBe(false);
        expect(element.hasAttribute('onclick')).toBe(false);
    });

    it('should make a new element when a shape changes kind, and remove what it drew on dispose', () => {
        // Arrange
        const { target, renderer } = make();
        renderer.update(treeOf({ a: { component: 'rect', width: 5, height: 5 } }));
        const before = renderer.elementOf(`${ROOT}.a`);

        // Act
        renderer.update(treeOf({ a: { component: 'circle', r: 5 } }));
        const after = renderer.elementOf(`${ROOT}.a`);
        renderer.dispose();

        // Assert
        expect(before?.localName).toBe('rect');
        expect(after?.localName).toBe('circle');
        expect(before?.isConnected).toBe(false);
        expect(target.children).toHaveLength(0);
        expect(renderer.elementOf(`${ROOT}.a`)).toBeUndefined();
    });

    it('should report a shape with path data that does not parse once and draw nothing for it', () => {
        // Arrange
        const { renderer, issues } = make();
        const tree = treeOf({ bad: { component: 'path', d: 'M 0 0 L x' }, good: { component: 'path', d: 'M 0 0 L 5 5' } });

        // Act
        renderer.update(tree);
        renderer.update(tree);

        // Assert
        expect(issues).toEqual([{ code: 'SUI-RUN-DRAW', path: `${ROOT}.bad`, reason: 'property "d" is not path data that parses, so the shape is not drawn' }]);
        expect(renderer.elementOf(`${ROOT}.bad`)).toBeUndefined();
        expect(renderer.elementOf(`${ROOT}.good`)?.getAttribute('d')).toBe('M 0 0 L 5 5');
    });

    it("should write a text's size and weight as its font size and weight", () => {
        // Arrange
        const { renderer } = make();

        // Act
        renderer.update(treeOf({ name: { component: 'drawText', _text: 'Paid', x: 72, y: 28, fontSize: 14, weight: 600 } }));

        // Assert
        expect(renderer.elementOf(`${ROOT}.name`)?.getAttribute('font-size')).toBe('14');
        expect(renderer.elementOf(`${ROOT}.name`)?.getAttribute('font-weight')).toBe('600');
    });

    it('should leave out a hidden shape and write rotate and scale as a transform about the centre', () => {
        // Arrange
        const { renderer } = make();

        // Act
        renderer.update(
            treeOf({
                gone: { component: 'rect', width: 5, height: 5, hidden: true },
                turned: { component: 'rect', x: 0, y: 0, width: 10, height: 10, rotate: 90 }
            })
        );

        // Assert
        expect(renderer.elementOf(`${ROOT}.gone`)).toBeUndefined();
        expect(renderer.elementOf(`${ROOT}.turned`)?.getAttribute('transform')).toBe('matrix(0 1 -1 0 10 0)');
    });

    it("should draw a shape's effect through one filter in defs, and replace it when the colour changes", () => {
        // Arrange
        const { target, renderer } = make();
        const filters = (): Element[] => [...target.querySelectorAll('svg > defs > filter')];

        // Act
        renderer.update(
            treeOf({
                a: { component: 'rect', width: 10, height: 10, effect: 'shadow' },
                b: { component: 'circle', r: 5, effect: 'shadow' },
                c: { component: 'rect', width: 10, height: 10, effect: 'none' }
            })
        );
        const first = filters();
        const element = renderer.elementOf(`${ROOT}.a`)!;
        const filterOfA = element.getAttribute('filter');
        const filterOfB = renderer.elementOf(`${ROOT}.b`)?.getAttribute('filter');
        const cHasFilter = renderer.elementOf(`${ROOT}.c`)?.hasAttribute('filter');
        renderer.update(treeOf({ a: { component: 'rect', width: 10, height: 10, effect: 'shadow', effectColor: 'rgb(255, 0, 0)' } }));
        const second = filters();

        // Assert
        expect(first).toHaveLength(1);
        expect(filterOfA).toBe(`url(#${first[0]!.id})`);
        expect(filterOfB).toBe(filterOfA);
        expect(cHasFilter).toBe(false);
        const shadow = first[0]!.querySelector('feDropShadow')!;
        expect([shadow.getAttribute('dy'), shadow.getAttribute('stdDeviation'), shadow.getAttribute('flood-color')]).toEqual(['2', '2', 'var(--ui-diagram-depth-shadow)']);
        expect(second).toHaveLength(1);
        expect(first[0]!.isConnected).toBe(false);
        expect(element.getAttribute('filter')).toBe(`url(#${second[0]!.id})`);
        expect(second[0]!.querySelector('feDropShadow')?.getAttribute('flood-color')).toBe('rgb(255, 0, 0)');
    });

    it('should draw a glow round a group as a whole and remove its filter when no shape has an effect', () => {
        // Arrange
        const { target, renderer } = make();

        // Act
        renderer.update(treeOf({ g: { component: 'drawGroup', effect: 'glow', children: { a: { component: 'rect', width: 5, height: 5 } } } }));
        const shadow = target.querySelector('svg > defs > filter > feDropShadow');
        const groupFilter = renderer.elementOf(`${ROOT}.g`)?.getAttribute('filter');
        const childFilter = renderer.elementOf(`${ROOT}.g.children.a`)?.hasAttribute('filter');
        renderer.update(treeOf({ g: { component: 'drawGroup', children: { a: { component: 'rect', width: 5, height: 5 } } } }));

        // Assert
        expect([shadow?.getAttribute('dy'), shadow?.getAttribute('stdDeviation'), shadow?.getAttribute('flood-color')]).toEqual(['0', '4', 'var(--ui-diagram-depth-glow)']);
        expect(groupFilter).toMatch(/^url\(#effect-\d+\)$/);
        expect(childFilter).toBe(false);
        expect(target.querySelector('svg > defs > filter')).toBeNull();
        expect(renderer.elementOf(`${ROOT}.g`)?.hasAttribute('filter')).toBe(false);
    });

    it('should add a built-in paint to defs as a gradient when a shape first names it', () => {
        // Arrange
        const { target, renderer } = make();

        // Act
        renderer.update(treeOf({ a: { component: 'rect', width: 10, height: 10, fill: 'diagramDepth' } }));

        // Assert
        const gradient = target.querySelector('svg > defs > linearGradient');
        expect(gradient).not.toBeNull();
        expect(renderer.elementOf(`${ROOT}.a`)?.getAttribute('fill')).toBe(`url(#${gradient!.id})`);
    });

    it('should lay a depth overlay after each filled closed shape of a shaded group, and none for a line or a shape that turns it off', () => {
        // Arrange
        const { target, renderer } = make();
        const children = {
            a: { component: 'rect', x: 0, y: 0, width: 10, height: 10, fill: '#ff0000', rotate: 45 },
            b: { component: 'circle', cx: 30, cy: 5, r: 5 },
            flat: { component: 'rect', x: 40, y: 0, width: 10, height: 10, shading: 'none' },
            rule: { component: 'line', points: [[0, 20], [50, 20]], stroke: '#000000' }
        };

        // Act
        renderer.update(treeOf({ g: { component: 'drawGroup', shading: 'depth', children } }));
        const overlays = [...target.querySelectorAll('[data-shape-overlay]')];
        const rect = renderer.elementOf(`${ROOT}.g.children.a`)!;
        const afterRect = rect.nextElementSibling;
        renderer.update(treeOf({ g: { component: 'drawGroup', children } }));

        // Assert
        expect(overlays.map((overlay) => overlay.getAttribute('data-shape-overlay'))).toEqual([`${ROOT}.g.children.a`, `${ROOT}.g.children.b`]);
        expect(afterRect).toBe(overlays[0]);
        expect(overlays[0]!.localName).toBe('rect');
        expect(overlays[0]!.getAttribute('fill')).toBe('url(#paint-diagramDepth)');
        expect(overlays[0]!.getAttribute('transform')).toBe(rect.getAttribute('transform'));
        expect([overlays[0]!.getAttribute('stroke'), overlays[0]!.getAttribute('pointer-events')]).toEqual(['none', 'none']);
        expect(overlays[1]!.localName).toBe('circle');
        expect(target.querySelector('#paint-diagramDepth')?.localName).toBe('linearGradient');
        expect(target.querySelectorAll('[data-shape-overlay]')).toHaveLength(0);
    });

    it('should paint own colours unless the drawing or a group says theme, and lay a pattern overlay between a shape and its depth overlay', () => {
        // Arrange
        const children = {
            box: { component: 'rect', x: 0, y: 0, width: 20, height: 20, fill: '#dbeafe', stroke: '#2563eb', ownFill: '#1d4ed8', ownStroke: '#1e3a8a', pattern: 'dots', patternColor: '#2563eb', ownPatternColor: '#ffffff' }
        };
        const own = make();
        const theme = make({ colors: 'theme' });

        // Act
        own.renderer.update(treeOf({ g: { component: 'drawGroup', shading: 'depth', children } }));
        theme.renderer.update(treeOf({ g: { component: 'drawGroup', shading: 'depth', children } }));
        const box = own.renderer.elementOf(`${ROOT}.g.children.box`)!;
        const boxColours = [box.getAttribute('fill'), box.getAttribute('stroke')];
        const pattern = box.nextElementSibling!;
        const depth = pattern.nextElementSibling!;
        const tile = own.target.querySelector(`${pattern.getAttribute('fill')!.slice(4, -1)} > path`);
        const themeBox = theme.renderer.elementOf(`${ROOT}.g.children.box`)!;
        const themeTile = theme.target.querySelector('svg > defs > pattern > path');
        own.renderer.update(treeOf({ g: { component: 'drawGroup', colors: 'theme', children: { box: { ...children.box, pattern: 'none' } } } }));

        // Assert
        expect(boxColours).toEqual(['#1d4ed8', '#1e3a8a']);
        expect([pattern.getAttribute('data-shape-pattern'), pattern.getAttribute('stroke'), pattern.getAttribute('pointer-events')]).toEqual([`${ROOT}.g.children.box`, 'none', 'none']);
        expect(depth.getAttribute('data-shape-overlay')).toBe(`${ROOT}.g.children.box`);
        expect(tile?.getAttribute('fill')).toBe('#ffffff');
        expect([themeBox.getAttribute('fill'), themeBox.getAttribute('stroke'), themeTile?.getAttribute('fill')]).toEqual(['#dbeafe', '#2563eb', '#2563eb']);
        expect(own.renderer.elementOf(`${ROOT}.g.children.box`)?.getAttribute('fill')).toBe('#dbeafe');
        expect(own.target.querySelectorAll('[data-shape-pattern], svg > defs > pattern')).toHaveLength(0);
    });

    it('should use the viewBox the caller passes and resolve once drawn', async () => {
        // Arrange
        const target = document.body.appendChild(document.createElement('div'));
        const renderer = createDrawingRenderer(target, {
            renderer: 'svg',
            viewBox: { x: 0, y: 0, width: 300, height: 150 },
            reducedMotion: () => false,
            readProperty: (name) => (name === 'viewBox' ? { x: 0, y: 0, width: 1, height: 1 } : undefined),
            onEvent: () => undefined
        });

        // Act
        renderer.update(treeOf({ a: { component: 'rect', width: 5, height: 5 } }));
        await renderer.drawn();

        // Assert
        expect(target.querySelector('svg')?.getAttribute('viewBox')).toBe('0 0 300 150');
        expect(target.querySelector('svg')?.getAttribute('preserveAspectRatio')).toBe('xMidYMid meet');
    });

    it('should not focus an interactive shape on a mouse press, which takes the focus from what had it', () => {
        // Arrange
        const { target, renderer } = make();
        renderer.update(treeOf({ pick: { component: 'rect', x: 0, y: 0, width: 50, height: 50, interactive: true } }));
        const element = renderer.elementOf(`${ROOT}.pick`) as SVGElement;
        const before = target.appendChild(document.createElement('button'));
        before.focus();

        // Act
        const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
        element.dispatchEvent(press);

        // Assert
        expect([press.defaultPrevented, element.getAttribute('tabindex'), document.activeElement]).toEqual([true, '0', document.body]);
    });
});
