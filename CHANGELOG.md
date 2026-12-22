# Changelog

## Unreleased
- **The shapes are assets.** The seed's 1,091 shapes are `asset/` parts of type `shape` under `diagrams.<notation>` or
  `illustration.<family>`, and its packs name `parts.assets`; the showcase board stays an app. Test: stateui-mcp's
  `test/shapes.test.ts` (`shapes:check`).
- **A shape's `velocity` and `body` are read through links.** `SHAPE_PROPERTIES` lists them, so a game reads a
  linked speed or body as it reads `x`. Test: stateui-components' `test/graphics.test.ts`.
- **The universal org's seed ships its vectors.** `seed.embeddings.json` holds the vectors of the seed's parts
  (statenet's `seed-embeddings`), so a server on an empty database copies them instead of embedding the seed at start.
  Test: a start on an empty database that embeds nothing.
- **A mouse press on an interactive shape leaves no focus ring.** The SVG renderer prevents the press's default focus
  and blurs what had focus, as a press on plain content does; Tab still reaches the shape. Test:
  `src/drawing/svgRenderer.browser.test.ts`, "should not focus an interactive shape on a mouse press, which takes the
  focus from what had it".
- **A drawing shape raises `drop`.** A pointer let go over an interactive shape whose press began outside the drawing
  raises `drop` at that shape, in the SVG and the canvas renderer, so a drag from elsewhere on the page lands on it.
  Checked in Magnetic's editor.
- **The shapes seed grows to 1091 shapes, its clip art traced from Pinhead and Twemoji.** 98 new clip art
  shapes, five or more in each clip art notation, traced from Pinhead (CC0) and Twemoji (CC-BY 4.0), and 152 new
  standard symbols across the diagram notations (ISO 5807 flowchart, BPMN 2.0, UML 2.5, C4, crow's foot ER, IEC 60617,
  IEEE 91, ISA 5.1, ISO 1219, ISO 7010, NSGC genogram, value stream mapping and others). Redrawn: the motorbike,
  helicopter, heart, bread and hammer from the sources; the UML actor and class header, the BPMN error marker, the lean
  pull arrow and go see, the electrical push button and battery, the JFET and photodiode, the flip-flop's pins, the P&ID
  compressor, check valve and relief valve, the bevel gear, the fluid power relief valve (normally closed), four safety
  signs, the sofa, the accessible seat and exit, and the cycle layouts' arrows. `NOTICE` credits the Twemoji shapes.
  Covered by stateui-mcp's `test/shapes.test.ts`.
- **The shapes seed's animals and sports are traced from Pinhead and Twemoji.** The dog, cat, bird, fish, horse, bee,
  butterfly, paw print, runner, dumbbell, bike, swimmer, whistle and racket and ball are Pinhead's public-domain map
  icons; the cow, turtle, stopwatch, goal and yoga pose are Twemoji's emoji under CC-BY 4.0, the yoga pose without a
  face. The kettlebell keeps its drawing. `NOTICE` credits both. Covered by stateui-mcp's `test/shapes.test.ts`.
- **The shapes seed's people are traced from Pinhead.** The ten figures of the people notation (standing, sitting,
  walking, presenting, waving, a team of three, a family, speaking, at a desk, with an idea) are Pinhead's public-domain
  map icons split into a head, a body and props; `NOTICE` names the source. Covered by stateui-mcp's `test/shapes.test.ts`.
- **The shapes seed's hands are traced from Twemoji.** The four people hands are Twemoji's emoji under CC-BY 4.0; `NOTICE` credits them.
- **The shapes seed's hands, bevel gear and heart are redrawn.** Rebuilt from stateui-mcp's shapes.
- **The shapes seed's board names the active scheme in its select.** Rebuilt from stateui-mcp's showcase.
- **`readShapeTree` reads only the aliases through the store when given them.** With the option `aliases` and the map as the store holds it, a shape's own values are taken as they are and only its aliased properties, children maps and slots go through `read` (a read map or slot with everything below it). Fix: a drawing read every property of every shape through the store on every change, about a second for the shapes showcase board's 8,000 nodes; it now takes about 40 ms. Test: `src/drawing/tree.test.ts`, "should read only the aliases through the store when given them, a linked map with everything below it, as a full read does".
- **One showcase board in place of the eight showcase apps.** The shapes seed holds `shape-showcase-board`: every shape on one pannable, zoomable drawing, a frame per notation in a column per field, and a screen of the drawing controls. Breaking: the eight `shape-showcase-<field>` apps are gone.
- **Own colours and pattern fills.** A shape paints its `ownFill`, `ownStroke` and `ownPatternColor` under `colors: own`, which it takes from its groups and, at the top, from the drawing (own unless the drawing says `theme`); a closed shape's `pattern` (dots, stripes, checks or grid) is drawn over its fill in `patternColor` (else its stroke) every `patternSize` units: an overlay filled with a `<pattern>` in SVG, tiles clipped to the outline on canvas. `readColors`, `rootOwn`, `ownPainted`, `readPattern` and `patternTile` in `effects.ts`; `SHAPE_PROPERTIES` lists the new properties. The shapes seed gives 291 clip art shapes their own colours and the clip art showcases an Own colours / Theme picker. Covered by `effects.test.ts` and `svgRenderer.browser.test.ts`.
- **Shadow, lift and glow effects, and depth shading.** Every drawing shape but a connector takes `effect` (`shadow` 2 below with a blur of 2, `lift` 6 below with a blur of 6, `glow` a halo of 4) and `effectColor` (unset takes `{diagram.depth.shadow}` or `{diagram.depth.glow}`): an SVG filter per effect and colour in `defs`, a canvas shadow scaled by the transform. `shading: depth`, which a group passes to its shapes, draws each filled closed shape again in the built-in `diagramDepth` paint, light at the top and shadow at the bottom in the theme's depth colours; the paint resolver builds a built-in paint the first time a shape names it. Every shape of the seed has depth shading and exposes its effect, shading and the fill and stroke of every part. Tests: `src/drawing/effects.test.ts`, `src/drawing/svgRenderer.browser.test.ts`, `src/drawing/paint.test.ts`.
- **183 more shapes and two showcase apps.** Ten notations (infographic layouts, people, business, office, education, maps, animals, construction, sports, music), more shapes in ten others and text slots on 76 shapes; the apps `shape-showcase-work` and `shape-showcase-world`. Test: stateui-mcp `test/shapes.test.ts`.
- **Fix: the clip art's turned parts line up.** Rebuilt from the kit, the shapes' rotated groups turn about their own point (the thermometer, capsule, pencil, telescope, card fan, gauge, alarm clock, carrot, wind turbine). Test: stateui-mcp `test/shapes.test.ts`.
- **Placed text.** The SVG and canvas renderers and the bounds draw a `drawText` with a `box` and a `place` (`placeOnBox`, `PLACES` in `geometry.ts`) centred on the box or just outside one edge, kept off it by 0.4 of the font size. The shapes org gives eleven shapes named text slots (pyramid levels, funnel stages, bullseye rings, layer stack, onion, staircase, bar chart, puzzle pieces, podium). Test: `src/drawing/geometry.test.ts`.
- **169 more shapes and two showcase apps.** The shapes org adds clip art (objects, weather and nature, transport, buildings, food, games), infographic figures, pictograms, decorative shapes and science, medical, device and energy pictures, each notation with its bundle, and the apps `shape-showcase-clipart` and `shape-showcase-infographics`. Test: stateui-mcp `test/shapes.test.ts`.
- **The shapes paint their parts in tone layers.** The shapes seed's parts use the diagram slots' `fill2`/`stroke2` and `fill3`/`stroke3`, so a duotone or tritone scheme colours a shape's parts; the cube, banner and thought bubble are split into parts. Test: stateui-mcp `test/shapes.test.ts`.
- **102 more shapes and a tiled showcase.** The shapes org adds `universal.mechanical.*`, `universal.fluidpower.*`,
  `universal.electronics.*` and `universal.geometry.*`, each with its bundle, and a fourth showcase app,
  `shape-showcase-mechanical`; every showcase screen shows its shapes as selectable tiles. Test: stateui-mcp
  `test/shapes.test.ts`.
- **The shapes paint from diagram slots, at 1.1.0.** Every shape's outline and label take `{diagram.<slot>.*}`, so a
  theme's `diagram` facet colours them by kind; shapes whose colour is their meaning (safety signs, a taken seat, a SWOT
  quadrant) keep their tones. The seed adds five themes, `shape-showcase-<scheme>`, that the showcase apps switch
  between. Test: stateui-mcp `test/shapes.test.ts`.
- **Breaking: chart series read `color.data.categorical.<n>.base`.** Test: `src/chart/drawingTree.test.ts`.
- **Fix: the showcase apps' drawings no longer letterbox.** The three `shape-showcase-*` apps are rebuilt with
  `fit: "width"` on every drawing, so each takes its viewBox's aspect ratio at any width. Existing workspace copies keep
  the old sizing. Test: stateui-mcp `test/shapes.test.ts` (the seed is the build of its sources).
- **The shapes org's seed ships here, with three showcase apps.** `seed/` holds owner 6's 387 shapes, 18 bundles and
  the apps `shape-showcase-software` (its notations and a drawing-controls screen: the three routes, every line end,
  the four arrangements and snapping and connecting by drag), `shape-showcase-engineering` and
  `shape-showcase-places`, a screen per notation drawing each of its shapes. Three apps, since every shape's tree
  counts toward an app document's 2000 nodes and the shapes alone pass it. `seed`, `seed.embeddings.json` and
  `./package.json` are in the package. Built by stateui-mcp's `shapes:build`; test: stateui-mcp's `test/shapes.test.ts`.
- **Connectors join shapes and follow them.** A `connector` shape names the shapes it joins by key path (or an
  `[x, y]` point) and an anchor of each (`auto` picks the pair with the shortest route); `resolveConnectors`
  (`src/connect/`) draws it as a group of its route, its line ends (19, in `ends.ts`) and its label, in the
  coordinates of its group. Routes are `straight`, `orthogonal` (a visibility-graph router with a bend penalty that
  goes round the other shapes, `routes/orthogonal.ts`, overlapping segments spread apart, an elbow past 500
  connectors) or `curved`, through any `waypoints`. Anchors are a `drawGroup`'s `anchors`, carried through the
  group transforms; a shape without them has the midpoints of its sides. An end that names no shape is reported as
  `SUI-RUN-DRAW` and the connector left out. Tests: `src/connect/resolveConnectors.test.ts`,
  `src/connect/routes/orthogonal.test.ts`.
- **A group arranges its shapes from its connectors.** `arrange` on a `drawGroup` (`layered` with a direction,
  `tree`, `grid`, `circle`; `gap`, `layerGap`, `columns`) places its children, inner groups first, and takes
  `draggable` from them (`src/diagram/arrange.ts`, `layered.ts`); `arrangedPositions` gives the positions the
  drawing's `arrange` command writes once. The renderers run `resolveDiagram` (arrange, then connectors) on every
  update, frame and drag move, so connectors follow a dragged shape. Tests: `src/diagram/layered.test.ts`,
  `src/diagram/arrange.test.ts`.
- **Drags snap, and a connector's ends drag.** With the drawing's `snap` (`{ grid, shapes }`, `src/drawing/snap.ts`)
  a dragged shape lines up with other shapes' edges and centres within 6 CSS pixels, drawing guides, or else lands on
  the grid in drawing units, and an arrow key moves it to the next grid line. A press near an end of an interactive connector with
  `draggable: "both"` drags that end; dropped near an anchor it snaps to it. The renderer calls the new `onConnect`
  and raises `connect`. The renderers take `none` as no paint, and a path with fill `none` is hit on its stroke only, so
  a connector's line does not catch presses inside its bend. Tests: `src/drawing/snap.test.ts`, `src/drawing/drag.test.ts`, stateui-components
  `test/atoms/connector.browser.test.ts`.
- **The 2D code of StateUI is its own library.** The drawing model with its SVG and canvas renderers, scheduler,
  transitions, animation, shape drag and images (`drawing/`), the chart builders and scales (`chart/`, all but
  `data.ts`), the painting engine (`paint/`), raster views (`raster/`) and `layoutTree` (`diagram/`) moved here from
  stateui-components' `src/shared/`, with their tests. Every module is exported by its path
  (`@punyts/stateui-2d/drawing/svgRenderer.js`); `.` exports the scales and `layoutTree`. `readImageBitmap` moved
  here from stateui-components' `field/files.ts` into `drawing/images.ts`. Apache-2.0. Tests: the moved `*.test.ts`,
  `src/drawing/svgRenderer.browser.test.ts`, `test/scheduler.fixture.test.ts`.
