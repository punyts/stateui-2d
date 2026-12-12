/*
 * The root of @punyts/stateui-2d holds the pure helpers a consumer outside StateUI's components uses. The renderers,
 * the scheduler and the rest are imported by their subpath (`@punyts/stateui-2d/drawing/render.js`), so a runtime
 * package takes only the modules its components use.
 */
export { createBandScale, createLinearScale, extentOf, niceTicks, stack, stackExtent } from './chart/scale.js';
export type { BandOptions, BandScale, Extent, LinearScale, NiceTicks, StackedValue, TickFormatter } from './chart/scale.js';
export { layoutTree } from './diagram/layoutTree.js';
export type { LayoutTreeInput, LayoutTreeOptions, LayoutTreeOutput, PlacedEdge, PlacedNode, TreeLinkIn, TreeNodeIn } from './diagram/layoutTree.js';
export { circle, grid, layered } from './diagram/layered.js';
export type { CircleOptions, GridOptions, LayeredOptions, LayoutDirection, LayoutEdge, LayoutItem, LayoutPlace } from './diagram/layered.js';
export { createOrthogonalRouter, elbow, nudge } from './connect/routes/orthogonal.js';
export type { Box, OrthogonalOptions, OrthogonalRouter, Point, RouteEnd, Side } from './connect/routes/orthogonal.js';
