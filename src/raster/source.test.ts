import { describe, expect, it } from 'vitest';
import { pictureSource } from './source.js';

describe('pictureSource', () => {
    it('should pass https and SVG data URLs and drop raster data URLs and other schemes', () => {
        // Arrange
        const values = ['https://example.com/a.png', 'data:image/svg+xml;utf8,<svg/>', 'data:image/svg+xml,<svg/>', 'data:image/png;base64,AAAA', 'http://example.com/a.png', 'javascript:alert(1)', 42];

        // Act
        const shown = values.map((value) => pictureSource(value));

        // Assert
        expect(shown).toEqual(['https://example.com/a.png', 'data:image/svg+xml;utf8,<svg/>', 'data:image/svg+xml,<svg/>', '', '', '', '']);
    });
});
