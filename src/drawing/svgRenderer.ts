import { createAnimations } from './animate.js';
import { DEFAULT_TEXT_SIZE, FITS, IDENTITY, PLACES, boundsAt, placeOnBox, hitTest, preserveAspectRatioOf, readFit, readViewBox, transformOf } from './geometry.js';
import type { Bounds, Matrix, ViewBox } from './geometry.js';
import { createShapeDrag, dragAxes } from './drag.js';
import { DEPTH_PAINT, isShadedKind, ownPainted, readColors, rootOwn, readEffect, readPattern, readShading } from './effects.js';
import type { ShapeEffect, ShapePattern } from './effects.js';
import { RasterSources, createImageLoader, imageSourceOf, loadImageUrl } from './images.js';
import { createPaintResolver } from './paint.js';
import type { Gradient, Paint, PaintResolver } from './paint.js';
import { registerDrawingRenderer } from './render.js';
import type { DrawingIssue, DrawingRenderer, DrawingRendererOptions, ShapeEventName } from './render.js';
import { createScheduler } from './scheduler.js';
import { ANCHORS, BASELINES, CAPS, JOINS, ShapeReader, Unusable, contentBox } from './shapeReader.js';
import { createTransitions, keyPath, settleMoves, styleReader, tokenNormalizer } from './transition.js';
import { locateShape, shapeAttrs } from './tree.js';
import { resolveDiagram } from '../connect/resolveConnectors.js';
import { guideShapes, readSnap } from './snap.js';
import type { Guide } from './snap.js';
import type { ShapeKind, ShapeTree } from './tree.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** The element each shape is drawn as. `drawRepeat` is a group its copies (its bound `children`) go into */
const TAGS: Readonly<Record<ShapeKind, string>> = {
    rect: 'rect',
    circle: 'circle',
    ellipse: 'ellipse',
    line: 'line',
    polyline: 'polyline',
    polygon: 'polygon',
    path: 'path',
    drawText: 'text',
    drawImage: 'image',
    drawGroup: 'g',
    drawRepeat: 'g',
    connector: 'g'
};

/** The SVG initial values of the paint attributes: a shape that keeps one writes nothing, so a group's value reaches it */
const INITIAL: Readonly<Record<string, string>> = { 'stroke-width': '1', opacity: '1', 'stroke-linecap': 'butt', 'stroke-linejoin': 'miter' };

/** A number as an attribute value: no exponent noise from the matrix maths */
const num = (value: number): string => String(Math.round(value * 1e6) / 1e6);

const isMatrixIdentity = (m: Matrix): boolean => m.every((value, index) => Math.abs(value - IDENTITY[index]!) < 1e-12);

/** A paint name made safe for an element id */
const idPart = (name: string): string => name.replace(/[^A-Za-z0-9_-]/g, '_');

/** What the renderer wrote for one shape, so a redraw writes only what differs and never reads the DOM */
interface Drawn {
    readonly element: SVGElement;
    readonly tag: string;
    attrs: Record<string, string>;
    text: string;
}

/** What a shape takes from the groups above it: whether it is under the `depth` shading, whether its fill paints and whether it paints in its own colours */
interface Inherited {
    readonly shaded: boolean;
    readonly fills: boolean;
    readonly own: boolean;
}

/** At the top a shape is not shaded, one with no fill paints in the text colour, and shapes paint in their theme colours */
const ROOT_INHERITED: Inherited = { shaded: false, fills: true, own: false };

/** The attributes of a shape its `depth` overlay copies: its geometry, transform and opacity */
const OVERLAY_ATTRS = ['x', 'y', 'width', 'height', 'rx', 'cx', 'cy', 'r', 'ry', 'points', 'd', 'transform', 'opacity'] as const;

/** True when a fill attribute paints something */
const fillPaints = (fill: string): boolean => fill !== 'none' && fill !== 'transparent';

/** What it wrote for the filter of one effect and colour */
interface DrawnFilter {
    readonly element: SVGElement;
    readonly id: string;
}

/** What it wrote for one gradient of `paints` */
interface DrawnGradient {
    readonly element: SVGElement;
    readonly signature: string;
}

/**
 * The SVG renderer (G1.5 of the graphics epic 1). It draws into an `svg` it adds to `target` with `createElementNS`
 * (one element per shape: `rect`, `circle`, `ellipse`, `line`, `polyline`, `polygon`, `path`, `text` for `drawText`,
 * `g` for `drawGroup` and `drawRepeat`) and writes every value through `setAttribute`, never a `style` attribute, so
 * it stays inside a `style-src 'self'` policy. Paint is written as presentation attributes (a token colour as
 * `var(--ui-…)`, a gradient of `paints` as `url(#…)` to a `defs` entry), so a component stylesheet rule can override
 * it. Each element carries `data-shape-path` and `data-shape-kind`, and a feeder's `attrs` as given. A `drawRepeat`'s
 * copies (its `children` as `expandRepeats` binds them, already capped at 2,000) are drawn into its `g` like a group's
 * children, one element per copy at `<repeat>.rows.<recordKey>`, so a change to one record touches only its element.
 *
 * A redraw keeps what it wrote per shape: it writes only the attributes and text that changed, removes the elements
 * of shapes that are gone, and moves elements (never recreates them) to follow the order of a `children` map. A shape
 * with a value it cannot draw (text where a number belongs, path data that does not parse) is left out and reported
 * once through `onIssue`; the others draw. `drawText` text is set with `textContent`, never as markup.
 *
 * Events (G1.7): the svg takes no pointer events (`pointer-events="none"`), so a shape without `interactive: true` is
 * not hit and a press on it or on empty space reaches nothing. An interactive shape is the button itself: `role="button"`,
 * `tabindex="0"`, `aria-label` from `_label` and `pointer-events="visiblePainted"` (a feeder's `attrs` may override the
 * first three); the shapes inside an interactive group take the group's. A click on it, or Enter or Space while it has
 * focus, is `press`; the pointer entering it is `hover`, once per entry. Each goes to `onEvent` with the shape's path
 * and key and the position in drawing units (the pointer's, or the shape's centre for a key or a click with no pointer)
 *
 * Drag (G1.7b, `createShapeDrag` of `drag.ts`): an interactive shape with `draggable` (and a feeder that passes
 * `onMove`) carries `data-draggable` with its axes. A press on it captures the pointer, the element follows every move
 * (only its own attributes are rewritten, nothing is written to the store), and the release hands the new `x` and `y`
 * to `onMove` and raises `dragEnd`; the click that ends a drag is not a press. Escape or a pointer cancel puts it back.
 * The arrow keys move a focused one by `step` (Shift ten), each key a finished move
 *
 * Motion (G1.8, `scheduler.ts` and `transition.ts`): a change of a number or of `fill` or `stroke` of a shape with
 * `transition` tweens in the renderer's own frame loop (only the moving shapes' attributes are rewritten each frame);
 * with reduced motion (`options.reducedMotion()`, asked on every update) it jumps. A position a drag or an arrow key
 * hands to `onMove` is shown at once, not tweened. `drawn()` resolves once the running tweens have ended
 *
 * Animate (G1.8b, `animate.ts`): a shape with `animate` plays its named animation (`spin`, `pulse`, `fade`, `blink`)
 * in the same frame loop, its `transform` or `opacity` rewritten each frame; nothing is written to the store. With
 * reduced motion it shows its resting values and no frame is asked for. `drawn()` does not wait for an animation
 *
 * Pictures (G1.9b, `images.ts`): a `drawImage` is an `image` element at `x`, `y`, `width` by `height` (each 0
 * when unset), its `fit` as `preserveAspectRatio`. The frame's policy has `img-src data:` and no `blob:`, so its
 * `href` is always a `data:` URL: a `data:` `src` as written, or for a file reference one built from the bytes
 * `options.readFile` gives. Each is decoded before it is set, and `drawn()` waits for that; a picture that cannot be
 * read or decoded is not drawn and is reported once as `SUI-RUN-FILE` (its reason the file code), and a `src` that is
 * not a png, jpeg, gif or webp picture is `SUI-RUN-DRAW`
 *
 * Effects (`effects.ts`): a shape with `effect` carries `filter="url(#…)"` to one `filter` in `defs` per effect and
 * colour (an `feDropShadow` in the shape's units, its `flood-color` a presentation attribute as fill is), removed when
 * no shape uses it any more. On a group the filter draws the group as a whole. Under the `depth` shading (inherited
 * from groups) a closed shape whose fill paints gets an overlay right after its element: the same kind, geometry,
 * transform and opacity, filled with the built-in `diagramDepth` gradient, no stroke, no pointer events
 */
export function createSvgRenderer(target: Element, options: DrawingRendererOptions): DrawingRenderer {
    const document = target.ownerDocument;
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'svg');
    // A shape with no fill of its own takes the text colour the stylesheet gives the svg
    svg.setAttribute('fill', 'currentColor');
    const defs = document.createElementNS(SVG_NS, 'defs');
    svg.append(defs);
    target.append(svg);

    const drawn = new Map<string, Drawn>();
    /** The `depth` overlay of each shaded shape, by the shape's path: a sibling right after its element */
    const overlays = new Map<string, Drawn>();
    /** The pattern overlay of each shape with a `pattern`, by the shape's path: a sibling between its element and its `depth` overlay */
    const patternOverlays = new Map<string, Drawn>();
    /** The `pattern` elements of the patterns, by pattern, size and colour, and those the shapes of the last sync used */
    const patterns = new Map<string, DrawnFilter>();
    let usedPatterns = new Set<string>();
    let patternCount = 0;
    const paths = new WeakMap<Element, string>();
    const gradients = new Map<string, DrawnGradient>();
    const clips = new Map<string, { element: SVGElement; id: string }>();
    /** The filters of the effects, by effect and colour, and those the shapes of the last sync used */
    const filters = new Map<string, DrawnFilter>();
    let usedFilters = new Set<string>();
    const reported = new Set<string>();
    let clipCount = 0;
    let filterCount = 0;
    let tree: readonly ShapeTree[] = [];
    let wanted = new Set<string>();
    let seen = new Set<string>();
    let rootAttrs: Record<string, string> = {};
    let disposed = false;
    /** The interactive shapes of the last update, by path: the ones that raise `press` and `hover` */
    let interactive = new Map<string, ShapeTree>();
    /** The path of the interactive shape the pointer is in, so `hover` fires once per entry */
    let hovered: string | undefined;

    const issue = (problem: DrawingIssue): void => {
        const key = 'reason' in problem ? `${problem.path}\u0000${problem.reason}` : `${problem.code}\u0000${problem.path}\u0000${problem.value}`;
        if (reported.has(key)) return;
        reported.add(key);
        try {
            options.onIssue?.(problem);
        } catch {
            // A failing reporter must not stop a drawing
        }
    };

    const paintsPath = options.path === undefined ? 'paints' : `${options.path}.paints`;
    const resolver: PaintResolver = createPaintResolver({ paints: options.readProperty('paints'), paintsPath, onIssue: issue });

    /** Writes the attributes that differ from what was written, and removes those no longer given */
    const writeAttrs = (element: Element, written: Record<string, string>, next: Record<string, string>): void => {
        for (const name of Object.keys(written)) if (!Object.hasOwn(next, name)) element.removeAttribute(name);
        for (const [name, value] of Object.entries(next)) if (written[name] !== value) element.setAttribute(name, value);
    };

    const gradientId = (name: string): string => `paint-${idPart(name)}`;

    const paintValue = (paint: Paint): string => {
        if (paint.kind === 'color') return paint.css;
        if (paint.kind === 'gradient') return `url(#${gradientId(paint.gradient.name)})`;
        return 'none';
    };

    /** The gradients of `paints` as `linearGradient` and `radialGradient` entries of `defs`, rebuilt only when one changed */
    const syncGradients = (): void => {
        const next = new Map<string, Gradient>(resolver.gradients);
        for (const [name, entry] of gradients) {
            if (next.has(name)) continue;
            entry.element.remove();
            gradients.delete(name);
        }
        for (const [name, gradient] of next) {
            const signature = JSON.stringify(gradient);
            const known = gradients.get(name);
            if (known?.signature === signature) continue;
            const element = document.createElementNS(SVG_NS, gradient.kind === 'linear' ? 'linearGradient' : 'radialGradient');
            element.setAttribute('id', gradientId(name));
            if (gradient.kind === 'linear') {
                for (const key of ['x1', 'y1', 'x2', 'y2'] as const) element.setAttribute(key, num(gradient[key]));
            } else {
                for (const key of ['cx', 'cy', 'r'] as const) element.setAttribute(key, num(gradient[key]));
            }
            for (const stop of gradient.stops) {
                const at = document.createElementNS(SVG_NS, 'stop');
                at.setAttribute('offset', num(stop.offset));
                at.setAttribute('stop-color', stop.color.css);
                element.append(at);
            }
            if (known === undefined) defs.append(element);
            else known.element.replaceWith(element);
            gradients.set(name, { element, signature });
        }
    };

    /**
     * The id of the `filter` in `defs` that draws an effect in a colour, made the first time a shape asks for it: one
     * `feDropShadow` whose offset and blur are in the shape's own units, so it scales with the drawing, in a region
     * twice the shape's box so the blur is not cut
     */
    const filterFor = (effect: ShapeEffect): string => {
        const key = `${effect.effect}\u0000${effect.color.css}`;
        usedFilters.add(key);
        const known = filters.get(key);
        if (known !== undefined) return known.id;
        const id = `effect-${++filterCount}`;
        const element = document.createElementNS(SVG_NS, 'filter');
        element.setAttribute('id', id);
        element.setAttribute('x', '-50%');
        element.setAttribute('y', '-50%');
        element.setAttribute('width', '200%');
        element.setAttribute('height', '200%');
        const shadow = document.createElementNS(SVG_NS, 'feDropShadow');
        shadow.setAttribute('dx', '0');
        shadow.setAttribute('dy', num(effect.look.dy));
        shadow.setAttribute('stdDeviation', num(effect.look.blur));
        // A presentation attribute, as fill is: a token colour is `var(--ui-…)`
        shadow.setAttribute('flood-color', effect.color.css);
        element.append(shadow);
        defs.append(element);
        filters.set(key, { element, id });
        return id;
    };

    /** What the top shapes inherit: the drawing's `colors` (own unless it says theme) */
    const rootInherited = (): Inherited => ({ ...ROOT_INHERITED, own: rootOwn(options.readProperty('colors')) });

    /** The id of the `pattern` element in `defs` that tiles a shape's pattern, made the first time one asks for it */
    const patternFor = (pattern: ShapePattern): string => {
        const key = `${pattern.pattern}\u0000${pattern.size}\u0000${pattern.color.css}`;
        usedPatterns.add(key);
        const known = patterns.get(key);
        if (known !== undefined) return known.id;
        const id = `pattern-${++patternCount}`;
        const element = document.createElementNS(SVG_NS, 'pattern');
        element.setAttribute('id', id);
        element.setAttribute('patternUnits', 'userSpaceOnUse');
        element.setAttribute('width', num(pattern.size));
        element.setAttribute('height', num(pattern.size));
        const tile = document.createElementNS(SVG_NS, 'path');
        tile.setAttribute('d', pattern.tile);
        tile.setAttribute('fill', pattern.color.css);
        element.append(tile);
        defs.append(element);
        patterns.set(key, { element, id });
        return id;
    };

    /** The `viewBox` and `preserveAspectRatio` of the svg: the caller's, the `viewBox` property, or the tree's bounds */
    const syncViewBox = (): void => {
        const box: ViewBox | undefined = options.viewBox ?? readViewBox(options.readProperty('viewBox')) ?? contentBox(tree);
        // No pointer events by default: only interactive shapes take them, a press elsewhere reaches nothing
        const next: Record<string, string> = { fill: 'currentColor', class: 'svg', 'pointer-events': 'none' };
        if (box !== undefined) next.viewBox = [box.x, box.y, box.width, box.height].map(num).join(' ');
        next.preserveAspectRatio = preserveAspectRatioOf(readFit(options.readProperty('fit')));
        writeAttrs(svg, rootAttrs, next);
        rootAttrs = next;
    };

    /** The paint attributes of a shape: only what it sets, so an unset one falls back to its group */
    const paintAttrs = (shape: ShapeTree, read: ShapeReader, attrs: Record<string, string>): void => {
        for (const name of ['fill', 'stroke'] as const) {
            const value = shape.properties[name];
            if (value === undefined || value === null || value === '') continue;
            attrs[name] = paintValue(resolver.resolve(value, shape.path, name));
        }
        const width = read.number('strokeWidth', 0);
        if (width !== undefined) attrs['stroke-width'] = num(width);
        const opacity = read.number('opacity', 0);
        if (opacity !== undefined) attrs.opacity = num(Math.min(1, opacity));
        const dash = read.numbers('dash');
        if (dash !== undefined) attrs['stroke-dasharray'] = dash.map(num).join(' ');
        const cap = read.word('cap', CAPS);
        if (cap !== undefined) attrs['stroke-linecap'] = cap;
        const join = read.word('join', JOINS);
        if (join !== undefined) attrs['stroke-linejoin'] = join;
        for (const [name, initial] of Object.entries(INITIAL)) if (attrs[name] === initial) delete attrs[name];
    };

    /** The geometry attributes of a shape by its kind; throws `Unusable` for a value it cannot draw */
    const geometryAttrs = (shape: ShapeTree, read: ShapeReader, attrs: Record<string, string>): void => {
        const put = (attr: string, value: number | undefined): void => {
            if (value !== undefined) attrs[attr] = num(value);
        };
        switch (shape.kind) {
            case 'rect':
                put('x', read.number('x'));
                put('y', read.number('y'));
                put('width', read.number('width', 0));
                put('height', read.number('height', 0));
                put('rx', read.number('radius', 0));
                break;
            case 'circle':
                put('cx', read.number('cx'));
                put('cy', read.number('cy'));
                put('r', read.number('r', 0));
                break;
            case 'ellipse':
                put('cx', read.number('cx'));
                put('cy', read.number('cy'));
                put('rx', read.number('rx', 0));
                put('ry', read.number('ry', 0));
                break;
            case 'line': {
                const points = read.points('points', 2);
                if (points === undefined) break;
                const [[x1, y1], [x2, y2]] = points as [[number, number], [number, number]];
                Object.assign(attrs, { x1: num(x1), y1: num(y1), x2: num(x2), y2: num(y2) });
                break;
            }
            case 'polyline':
            case 'polygon': {
                const points = read.points('points');
                if (points !== undefined) attrs.points = points.map(([x, y]) => `${num(x)},${num(y)}`).join(' ');
                break;
            }
            case 'path': {
                // The commands are parsed only to refuse path data that does not parse; the text is written as given
                if (read.pathCommands('d') !== undefined) attrs.d = shape.properties.d as string;
                break;
            }
            case 'drawText': {
                const box = read.points('box', 2);
                const place = read.word('place', PLACES);
                const placed = box !== undefined && place !== undefined ? placeOnBox(box, place, read.number('fontSize', 0) ?? DEFAULT_TEXT_SIZE) : undefined;
                put('x', placed?.x ?? read.number('x'));
                put('y', placed?.y ?? read.number('y'));
                attrs['text-anchor'] = placed?.anchor ?? read.word('anchor', ANCHORS) ?? 'start';
                attrs['dominant-baseline'] = placed?.baseline ?? read.word('baseline', BASELINES) ?? 'alphabetic';
                const font = read.fontProperty('font');
                if (font !== undefined) attrs['font-family'] = `var(${font})`;
                put('font-size', read.number('fontSize', 0));
                put('font-weight', read.number('weight', 100));
                break;
            }
            case 'drawImage':
                put('x', read.number('x'));
                put('y', read.number('y'));
                put('width', read.number('width', 0) ?? 0);
                put('height', read.number('height', 0) ?? 0);
                attrs.preserveAspectRatio = preserveAspectRatioOf(read.word('fit', FITS) ?? 'contain');
                break;
            case 'drawGroup':
            case 'drawRepeat':
                break;
        }
        // x and y (an offset in the transform for most kinds) are checked here so a bad one is reported, not taken as 0
        read.transform();
    };

    /** The element of a shape, made when it is new or its kind changed */
    const elementFor = (shape: ShapeTree, tag: string): Drawn => {
        const known = drawn.get(shape.path);
        if (known !== undefined && known.tag === tag) return known;
        known?.element.remove();
        const element = document.createElementNS(SVG_NS, tag);
        paths.set(element, shape.path);
        const entry: Drawn = { element, tag, attrs: {}, text: '' };
        drawn.set(shape.path, entry);
        return entry;
    };

    /** Removes the element of a shape that is no longer drawn (it and everything inside it) */
    const drop = (path: string): void => {
        const entry = drawn.get(path);
        if (entry === undefined) return;
        entry.element.remove();
        drawn.delete(path);
        overlays.get(path)?.element.remove();
        overlays.delete(path);
        patternOverlays.get(path)?.element.remove();
        patternOverlays.delete(path);
    };

    /**
     * Pictures (G1.9b): each picture is loaded once as a `data:` URL (`loadImageUrl`: a PNG of a raster, or one built from
     * the file's bytes, decoded before it is used); the `image` element gets it as `href` once it is loaded. The
     * `drawImage` shapes still loading are drawn again when a load ends
     */
    let loading = new Set<string>();
    // The raster sources by shape path, kept while their blocks are the same
    const rasters = new RasterSources();
    const images = createImageLoader<string>({
        load: loadImageUrl(document, options.readFile, options.compressor),
        onSettled() {
            if (disposed) return;
            const paths = [...loading];
            loading = new Set();
            for (const path of paths) {
                redraw(locateShape(tree, path));
            }
        }
    });

    /**
     * The `href` of a `drawImage`: its URL once loaded, undefined while it loads or with no `src`, false when it cannot
     * be loaded (reported once as `SUI-RUN-FILE`, the shape not drawn); throws `Unusable` for a `src` that is not a picture
     */
    const pictureOf = (shape: ShapeTree): string | false | undefined => {
        const source = imageSourceOf(shape.properties.src, shape.properties.raster, shape.path, rasters);
        if (source === undefined) return undefined;
        const state = images.use(source);
        if (state.status === 'ready') return state.value;
        if (state.status === 'failed') {
            issue({ code: 'SUI-RUN-FILE', path: shape.path, reason: state.reason });
            return false;
        }
        loading.add(shape.path);
        return undefined;
    };

    /** Draws one shape and gives its element, or undefined when it is not drawn */
    const drawShape = (shape: ShapeTree, inherited: Inherited = ROOT_INHERITED): SVGElement | undefined => {
        // A hidden shape (the shared `hidden`) is left out like a removed one
        if (shape.properties.hidden === true) return undefined;
        const read = new ShapeReader(shape);
        const attrs: Record<string, string> = {};
        let text = '';
        let picture: string | false | undefined;
        let shaded = false;
        let own = false;
        let pattern: ShapePattern | undefined;
        try {
            geometryAttrs(shape, read, attrs);
            if (shape.kind === 'drawText') text = read.text('_text');
            if (shape.kind === 'drawImage') picture = pictureOf(shape);
            // Under `colors: own` a shape paints with its own colours where it gives them
            own = readColors(read, inherited.own);
            const painted = own ? ownPainted(shape) : shape;
            paintAttrs(painted, read, attrs);
            pattern = readPattern(painted, read, resolver);
            const effect = readEffect(shape, read, resolver);
            if (effect !== undefined) attrs.filter = `url(#${filterFor(effect)})`;
            shaded = readShading(shape, read, inherited.shaded);
        } catch (error) {
            if (!(error instanceof Unusable)) throw error;
            issue({ code: 'SUI-RUN-DRAW', path: shape.path, reason: `${error.message}, so the shape is not drawn` });
            drop(shape.path);
            return undefined;
        }
        if (picture === false) {
            drop(shape.path);
            return undefined;
        }
        if (picture !== undefined) attrs.href = picture;
        const matrix = transformOf(shape);
        if (!isMatrixIdentity(matrix)) attrs.transform = `matrix(${matrix.map(num).join(' ')})`;
        if (shape.properties.interactive === true) {
            // An SVG element is not a native button: the role, the tab stop and the name make it one, and the keys are
            // handled below. The svg takes no pointer events, so an interactive shape turns them back on for itself
            interactive.set(shape.path, shape);
            attrs.role = 'button';
            attrs.tabindex = '0';
            const label = shape.properties._label;
            if (typeof label === 'string' && label !== '') attrs['aria-label'] = label;
            attrs['pointer-events'] = 'visiblePainted';
            // A connector drags by its ends, not as a whole
            const axes = options.onMove === undefined || shape.follows !== undefined ? [] : dragAxes(shape);
            if (axes.length > 0) attrs['data-draggable'] = axes.length === 2 ? 'both' : axes[0]!;
        }
        Object.assign(attrs, shapeAttrs(shape.attrs));
        attrs['data-shape-path'] = shape.path;
        attrs['data-shape-kind'] = shape.kind;

        const entry = elementFor(shape, TAGS[shape.kind]);
        seen.add(shape.path);
        // A shape's own fill decides whether it paints; with none it paints as its group does
        const fills = attrs.fill === undefined ? inherited.fills : fillPaints(attrs.fill);
        const inner: Inherited = { shaded, fills, own };
        if (shape.kind === 'drawGroup') {
            const clip = shape.clip === undefined ? undefined : drawClip(shape, shape.clip);
            if (clip !== undefined) attrs['clip-path'] = `url(#${clip})`;
            place(entry.element, shape.children, inner);
        } else if (shape.kind === 'drawRepeat') {
            // One element per copy the feeder bound (`expandRepeats`), keyed by its path `<repeat>.rows.<recordKey>`
            place(entry.element, shape.children, inner);
        }
        writeAttrs(entry.element, entry.attrs, attrs);
        entry.attrs = attrs;
        syncOverlay(shape, entry, shaded && fills && isShadedKind(shape.kind));
        syncPatternOverlay(shape, entry, fills ? pattern : undefined);
        if (shape.kind === 'drawText' && entry.text !== text) {
            entry.text = text;
            entry.element.textContent = text;
        }
        return entry.element;
    };

    /**
     * The `depth` overlay of a shape: an element of the same kind right after the shape's, with its geometry, transform
     * and opacity, filled with the built-in `diagramDepth` gradient on its own box, no stroke and no pointer events.
     * Removed when the shape is no longer shaded or its fill paints nothing
     */
    const syncOverlay = (shape: ShapeTree, entry: Drawn, shade: boolean): void => {
        let overlay = overlays.get(shape.path);
        const depth = shade ? paintValue(resolver.resolve(DEPTH_PAINT, shape.path, 'shading')) : 'none';
        if (depth === 'none') {
            overlay?.element.remove();
            overlays.delete(shape.path);
            return;
        }
        const next: Record<string, string> = {};
        for (const name of OVERLAY_ATTRS) if (entry.attrs[name] !== undefined) next[name] = entry.attrs[name]!;
        Object.assign(next, { fill: depth, stroke: 'none', 'pointer-events': 'none', 'aria-hidden': 'true', 'data-shape-overlay': shape.path });
        if (overlay === undefined || overlay.tag !== entry.tag) {
            overlay?.element.remove();
            overlay = { element: document.createElementNS(SVG_NS, entry.tag), tag: entry.tag, attrs: {}, text: '' };
            overlays.set(shape.path, overlay);
        }
        writeAttrs(overlay.element, overlay.attrs, next);
        overlay.attrs = next;
        const parent = entry.element.parentNode;
        if (parent !== null && entry.element.nextSibling !== overlay.element) parent.insertBefore(overlay.element, entry.element.nextSibling);
    };

    /**
     * The pattern overlay of a shape: an element of the same kind right after the shape's (before its `depth` overlay),
     * with its geometry, transform and opacity, filled with the pattern's tile, no stroke and no pointer events. Removed
     * when the shape draws no pattern or its fill paints nothing
     */
    const syncPatternOverlay = (shape: ShapeTree, entry: Drawn, pattern: ShapePattern | undefined): void => {
        let overlay = patternOverlays.get(shape.path);
        if (pattern === undefined) {
            overlay?.element.remove();
            patternOverlays.delete(shape.path);
            return;
        }
        const next: Record<string, string> = {};
        for (const name of OVERLAY_ATTRS) if (entry.attrs[name] !== undefined) next[name] = entry.attrs[name]!;
        Object.assign(next, { fill: `url(#${patternFor(pattern)})`, stroke: 'none', 'pointer-events': 'none', 'aria-hidden': 'true', 'data-shape-pattern': shape.path });
        if (overlay === undefined || overlay.tag !== entry.tag) {
            overlay?.element.remove();
            overlay = { element: document.createElementNS(SVG_NS, entry.tag), tag: entry.tag, attrs: {}, text: '' };
            patternOverlays.set(shape.path, overlay);
        }
        writeAttrs(overlay.element, overlay.attrs, next);
        overlay.attrs = next;
        const parent = entry.element.parentNode;
        if (parent !== null && entry.element.nextSibling !== overlay.element) parent.insertBefore(overlay.element, entry.element.nextSibling);
    };

    /** Draws a shape again on its own (a tween's frame, a drag, a loaded picture), with what it inherits from `chain`, its groups */
    const redraw = (chain: readonly ShapeTree[] | undefined): void => {
        const shape = chain?.[chain.length - 1];
        if (chain === undefined || shape === undefined) return;
        let inherited = rootInherited();
        for (const group of chain.slice(0, -1)) {
            const fill = drawn.get(group.path)?.attrs.fill;
            let shaded = inherited.shaded;
            let own = inherited.own;
            try {
                const read = new ShapeReader(group);
                shaded = readShading(group, read, inherited.shaded);
                own = readColors(read, inherited.own);
            } catch (error) {
                if (!(error instanceof Unusable)) throw error;
            }
            inherited = { shaded, own, fills: fill === undefined ? inherited.fills : fillPaints(fill) };
        }
        drawShape(shape, inherited);
    };

    /** The `clipPath` of a group in `defs`, holding its clip shape; gives its id, or undefined when the clip is not drawn */
    const drawClip = (group: ShapeTree, shape: ShapeTree): string | undefined => {
        let clip = clips.get(group.path);
        if (clip === undefined) {
            const element = document.createElementNS(SVG_NS, 'clipPath');
            const id = `clip-${++clipCount}`;
            element.setAttribute('id', id);
            defs.append(element);
            clip = { element, id };
            clips.set(group.path, clip);
        }
        place(clip.element, [shape], { shaded: false, fills: true, own: false });
        return seen.has(shape.path) ? clip.id : undefined;
    };

    /**
     * Puts the elements of `shapes` into `parent` in their order. An element already in place stays where it is, one
     * out of place is moved (never recreated), and elements of shapes that are gone are skipped for the sweep
     */
    const place = (parent: Element, shapes: readonly ShapeTree[], inherited: Inherited = ROOT_INHERITED): void => {
        // The position is kept as the element placed last, since drawing a shape may remove the element after it
        let previous: ChildNode | null = parent === svg ? defs : null;
        for (const shape of shapes) {
            const element = drawShape(shape, inherited);
            if (element === undefined) continue;
            let cursor: ChildNode | null = previous === null ? parent.firstChild : previous.nextSibling;
            while (cursor !== null && cursor !== element && !wanted.has(paths.get(cursor as Element) ?? '')) cursor = cursor.nextSibling;
            if (element !== cursor) parent.insertBefore(element, cursor);
            previous = element;
            // A shape's pattern overlay follows right after it, and its `depth` overlay after that
            for (const overlay of [patternOverlays.get(shape.path)?.element, overlays.get(shape.path)?.element]) {
                if (overlay === undefined) continue;
                if (previous.nextSibling !== overlay) parent.insertBefore(overlay, previous.nextSibling);
                previous = overlay;
            }
        }
    };

    const collectPaths = (shapes: readonly ShapeTree[], into: Set<string>): void => {
        for (const shape of shapes) {
            into.add(shape.path);
            collectPaths(shape.children, into);
            if (shape.clip !== undefined) collectPaths([shape.clip], into);
        }
    };

    let frame: Promise<void> | undefined;

    /** Resolves after the next animation frame (at once with no window) */
    const nextFrame = (): Promise<void> =>
        new Promise((resolve) => {
            const view = document.defaultView;
            if (view === null) resolve();
            else view.requestAnimationFrame(() => resolve());
        });

    /** The interactive shape an event target is in: the nearest drawn element at or above it that is interactive */
    const shapeAt = (target: EventTarget | null): ShapeTree | undefined => {
        let node = target instanceof Node ? target : null;
        while (node !== null && node !== svg) {
            const path = node instanceof Element ? paths.get(node) : undefined;
            const shape = path === undefined ? undefined : interactive.get(path);
            if (shape !== undefined) return shape;
            node = node.parentNode;
        }
        return undefined;
    };

    /** A pointer position in drawing units (the svg's own user space, its `viewBox`) */
    const toDrawing = (event: MouseEvent): { x: number; y: number } => {
        const matrix = svg.getScreenCTM();
        if (matrix === null) return { x: 0, y: 0 };
        const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
        return { x: point.x, y: point.y };
    };

    /** The centre of a shape in drawing units, the position of a press that has no pointer (a key, a scripted click) */
    const centreOf = (shape: ShapeTree): { x: number; y: number } => {
        const box = boundsAt(tree, shape.path);
        return box === undefined ? { x: 0, y: 0 } : { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    };

    const raise = (name: ShapeEventName, shape: ShapeTree, at: { x: number; y: number }): void => {
        options.onEvent({ name, shape: shape.path, key: shape.key, x: at.x, y: at.y });
    };

    /** Transitions: the tweened shapes are redrawn alone in each frame of the scheduler */
    const view = document.defaultView;
    const scheduler = createScheduler({
        requestFrame: view === null ? undefined : (callback) => view.requestAnimationFrame(callback),
        cancelFrame: (handle) => view?.cancelAnimationFrame(handle),
        onFrame(changed) {
            if (disposed) return;
            tree = resolved(drag.apply(animations.decorate(transitions.current())));
            // Connectors follow tweened shapes: the whole tree is synced
            if (connected) {
                sync();
                return;
            }
            for (const path of new Set([...[...changed].map(keyPath), ...animations.paths()])) {
                redraw(locateShape(tree, path));
            }
        }
    });
    const transitions = createTransitions({ scheduler, read: styleReader(svg), normalize: tokenNormalizer(document) });
    const animations = createAnimations(scheduler);

    /** The guide lines of a drag in progress, and whether the last sync drew some */
    let guides: readonly Guide[] = [];
    let shownGuides = false;
    /** True while the tree drawn has connectors: a drag then syncs the whole tree, so they follow */
    let connected = false;

    /** The tree to draw for a tree of the feeder's: arranged, its connectors drawn, the guides of a drag on top */
    const resolved = (next: readonly ShapeTree[]): readonly ShapeTree[] => {
        const result = resolveDiagram(next);
        connected = result.shapes !== next;
        for (const problem of result.issues) issue(problem);
        if (guides.length === 0) return result.shapes;
        const matrix = svg.getScreenCTM();
        return [...result.shapes, ...guideShapes(guides, matrix === null || matrix.a === 0 ? 1 : 1 / Math.abs(matrix.a))];
    };

    /** Writes the whole tree into the svg: the elements of shapes that are gone are dropped */
    const sync = (): void => {
        wanted = new Set();

            collectPaths(tree, wanted);
            seen = new Set();
            loading = new Set();
            interactive = new Map();
            usedFilters = new Set();
            usedPatterns = new Set();
            resolver.update({ paints: options.readProperty('paints'), paintsPath });
            syncGradients();
            syncViewBox();
            place(svg, tree, rootInherited());
            // A built-in paint (DIAGRAM_PAINTS) joins the gradients when a shape first names it
            syncGradients();
            if (hovered !== undefined && !interactive.has(hovered)) hovered = undefined;
            for (const path of [...drawn.keys()]) if (!seen.has(path)) drop(path);
            // The pictures no shape uses any more are let go
            images.sweep();
            rasters.sweep();
            for (const [path, clip] of clips) {
                if (seen.has(path) && drawn.get(path)?.attrs['clip-path'] !== undefined) continue;
                clip.element.remove();
                clips.delete(path);
            }
            // The filters no shape uses any more are removed, as the gradients are
            for (const [key, filter] of filters) {
                if (usedFilters.has(key)) continue;
                filter.element.remove();
                filters.delete(key);
            }
            for (const [key, pattern] of patterns) {
                if (usedPatterns.has(key)) continue;
                pattern.element.remove();
                patterns.delete(key);
            }
            frame = undefined;
    };

    /**
     * Drags: a moved shape is redrawn alone (its element's attributes), from the tree with it moved. When connectors follow
     * it, or snapping draws guides, the whole tree is synced instead, so the routes and the guides move with it
     */
    const drag = createShapeDrag({
        options: settleMoves(options, transitions),
        toDrawing,
        snap: () => readSnap(options.readProperty('snap')),
        pixelSize: () => {
            const matrix = svg.getScreenCTM();
            return matrix === null || matrix.a === 0 ? 1 : 1 / Math.abs(matrix.a);
        },
        guides(next) {
            guides = next;
        },
        show(next, path) {
            if (disposed) return;
            tree = resolved(next);
            if (connected || guides.length > 0 || shownGuides) {
                shownGuides = guides.length > 0;
                sync();
                return;
            }
            redraw(locateShape(tree, path));
        }
    });

    /** True from a press in the drawing until it is let go: a pointer let go with none is a drop from elsewhere */
    let pressedHere = false;
    /** A pointer let go over an interactive shape after a press that began outside the drawing is a `drop` there */
    const onUp = (event: PointerEvent): void => {
        const was = pressedHere;
        pressedHere = false;
        if (was) return;
        const shape = shapeAt(event.target);
        if (shape !== undefined) raise('drop', shape, toDrawing(event));
    };

    /** A press on a draggable interactive shape may start a drag (the pointer is captured on its element) */
    const onDown = (event: PointerEvent): void => {
        pressedHere = true;
        const shape = shapeAt(event.target);
        const element = shape === undefined ? undefined : drawn.get(shape.path)?.element;
        if (shape !== undefined && element !== undefined) drag.pointerDown(event, shape, element, svg);
    };

    /**
     * A mouse press on an interactive shape does not focus it, so no focus ring is left round what was clicked: focus
     * leaves what had it, as a press on plain content does (a field there commits). The keyboard still reaches it with Tab
     */
    const onMouseDown = (event: MouseEvent): void => {
        if (shapeAt(event.target) === undefined) return;
        event.preventDefault();
        const active = document.activeElement;
        if (active instanceof HTMLElement || active instanceof SVGElement) active.blur();
    };

    /** A click on an interactive shape is a press; one with no pointer (`detail` 0, as `element.click()`) is at its centre */
    const onClick = (event: MouseEvent): void => {
        if (drag.swallowClick()) return;
        const shape = shapeAt(event.target);
        if (shape !== undefined) raise('press', shape, event.detail === 0 ? centreOf(shape) : toDrawing(event));
    };

    /** Enter and Space on a focused interactive shape are a press, as on a native button (held keys do not repeat it) */
    const onKey = (event: KeyboardEvent): void => {
        const shape = shapeAt(event.target);
        if (shape === undefined) return;
        // The arrow keys move a draggable shape
        if (drag.key(event, shape)) return;
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        if (!event.repeat) raise('press', shape, centreOf(shape));
    };

    /** The pointer entered an element: `hover` when that puts it in an interactive shape it was not in */
    const onOver = (event: PointerEvent): void => {
        const shape = shapeAt(event.target);
        if (shape?.path === hovered) return;
        hovered = shape?.path;
        if (shape !== undefined) raise('hover', shape, toDrawing(event));
    };

    /** The pointer left an element: out of the hovered shape unless it went to another part of the same one */
    const onOut = (event: PointerEvent): void => {
        if (shapeAt(event.relatedTarget)?.path !== hovered) hovered = undefined;
    };

    svg.addEventListener('pointerdown', onDown);
    svg.addEventListener('pointerup', onUp);
    svg.addEventListener('click', onClick);
    svg.addEventListener('keydown', onKey);
    svg.addEventListener('pointerover', onOver);
    svg.addEventListener('pointerout', onOut);
    svg.addEventListener('mousedown', onMouseDown);

    return {
        update(next: readonly ShapeTree[]): void {
            if (disposed) return;
            // Reduced motion is asked for each update (the feeder reads it on mount and when the motion overlay changes);
            // a changed value of a shape with `transition` starts at the value on screen, and a drag in progress keeps
            // its shape where the pointer has it
            scheduler.setReduced(options.reducedMotion());
            tree = resolved(drag.apply(animations.follow(transitions.apply(next))));
            sync();
        },
        hit(x: number, y: number): ShapeTree | undefined {
            return disposed ? undefined : hitTest(tree, x, y, { interactive: true });
        },
        boundsOf(path: string): Bounds | undefined {
            return disposed ? undefined : boundsAt(tree, path);
        },
        elementOf(id: string): Element | undefined {
            return disposed ? undefined : drawn.get(id)?.element;
        },
        drawn(): Promise<void> {
            if (disposed) return Promise.resolve();
            frame ??= new Promise<void>((resolve) => {
                const view = document.defaultView;
                if (view === null) resolve();
                else view.requestAnimationFrame(() => resolve());
            });
            // On screen once the tweens that run have ended, so a screenshot shows where the shapes go; and once the
            // pictures that load are decoded and set (a frame after the last one is)
            const pictures = loading.size > 0;
            return frame
                .then(() => scheduler.settled())
                .then(() => (pictures ? images.settled().then(nextFrame) : undefined));
        },
        dispose(): void {
            if (disposed) return;
            disposed = true;
            drag.dispose();
            scheduler.dispose();
            transitions.dispose();
            animations.dispose();
            images.dispose();
            svg.removeEventListener('pointerdown', onDown);
            svg.removeEventListener('pointerup', onUp);
            svg.removeEventListener('click', onClick);
            svg.removeEventListener('mousedown', onMouseDown);
            svg.removeEventListener('keydown', onKey);
            svg.removeEventListener('pointerover', onOver);
            svg.removeEventListener('pointerout', onOut);
            interactive.clear();
            hovered = undefined;
            svg.remove();
            drawn.clear();
            gradients.clear();
            clips.clear();
            filters.clear();
            overlays.clear();
            patterns.clear();
            patternOverlays.clear();
            tree = [];
        }
    };
}

registerDrawingRenderer('svg', createSvgRenderer);
