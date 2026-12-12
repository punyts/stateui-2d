/**
 * The picture addresses `image.src`, `avatar.src`, `avatarGroup`'s pictures and `mediaPlayer.poster` take: `https:`,
 * an SVG `data:` URL, or nothing. The same pattern as their shapes' `pattern` validators
 */
export const PICTURE_SOURCE = /^(?:data:image\/svg\+xml[;,]|https:|$)/;

/**
 * The picture address to draw, or an empty string. The document check holds a written `src` to `PICTURE_SOURCE`, but a
 * linked one (`<-src`) is a state value no pattern checked, so the view draws only what passes it here: a raster
 * `data:` URL never reaches an `img`
 */
export const pictureSource = (value: unknown): string => (typeof value === 'string' && PICTURE_SOURCE.test(value) ? value : '');
