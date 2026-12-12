# Changelog

## Unreleased
- **The 2D code of StateUI is its own library.** The drawing model with its SVG and canvas renderers, scheduler,
  transitions, animation, shape drag and images (`drawing/`), the chart builders and scales (`chart/`, all but
  `data.ts`), the painting engine (`paint/`), raster views (`raster/`) and `layoutTree` (`diagram/`) moved here from
  stateui-components' `src/shared/`, with their tests. Every module is exported by its path
  (`@punyts/stateui-2d/drawing/svgRenderer.js`); `.` exports the scales and `layoutTree`. `readImageBitmap` moved
  here from stateui-components' `field/files.ts` into `drawing/images.ts`. Apache-2.0. Tests: the moved `*.test.ts`,
  `src/drawing/svgRenderer.browser.test.ts`, `test/scheduler.fixture.test.ts`.
