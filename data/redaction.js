'use strict';

const MASKIFY_REDACTION = (() => {
  const text = '########';
  const elements = new WeakSet();

  function contains(node) {
    for (let element = node.parentElement; element; element = element.parentElement) {
      if (elements.has(element)) return true;
    }
    return false;
  }

  function createPattern(context) {
    const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
    const random = crypto.getRandomValues(new Uint8Array(10));
    const letters = Array.from(random, value => alphabet[value % alphabet.length]).join('');
    const decoy = `${letters.slice(0, 4)}@${letters.slice(4, 7)}.${letters.slice(7)}`;
    const source = document.createElement('canvas');
    const sourceContext = source.getContext('2d');
    const coarse = document.createElement('canvas');
    const coarseContext = coarse.getContext('2d');
    if (!sourceContext || !coarseContext) return null;

    const font = `${context.fontStyle} ${context.fontWeight} ${context.fontSize} ${context.fontFamily}`;
    const cell = Math.max(2, Math.round(parseFloat(context.fontSize) / 4));
    sourceContext.font = font;
    const glyphAlphabet = `${alphabet}@.`;
    const metrics = sourceContext.measureText(glyphAlphabet);
    const textWidth = sourceContext.measureText(text).width;
    const ascent = Math.ceil(Math.max(metrics.fontBoundingBoxAscent || 0, metrics.actualBoundingBoxAscent));
    const descent = Math.ceil(Math.max(metrics.fontBoundingBoxDescent || 0, metrics.actualBoundingBoxDescent));
    const decoyMetrics = sourceContext.measureText(decoy);
    const padding = cell * 2;
    const left = Math.ceil(Math.max(0, decoyMetrics.actualBoundingBoxLeft)) + padding;
    const sourceWidth = Math.ceil((left + Math.max(decoyMetrics.width,
      decoyMetrics.actualBoundingBoxRight) + padding) / cell) * cell;
    const height = Math.ceil((ascent + descent + padding * 2) / cell) * cell;
    const baseline = ascent + padding;
    source.width = sourceWidth * 4;
    source.height = height * 4;
    coarse.width = sourceWidth / cell;
    coarse.height = height / cell;
    sourceContext.scale(4, 4);
    sourceContext.font = font;
    sourceContext.fillStyle = '#000';
    sourceContext.fillText(decoy, left, baseline);
    coarseContext.imageSmoothingEnabled = true;
    coarseContext.imageSmoothingQuality = 'high';
    coarseContext.drawImage(source, 0, 0, coarse.width, coarse.height);
    const pixels = coarseContext.getImageData(0, 0, coarse.width, coarse.height).data;
    const coverage = (x, y) => Math.min(255,
      Math.round(pixels[(y * coarse.width + x) * 4 + 3] * 1.8 / 64) * 64) / 255;
    let inkLeft = sourceWidth;
    let inkRight = 0;
    for (let y = 0; y < coarse.height; y++) {
      for (let x = 0; x < coarse.width; x++) {
        if (coverage(x, y) > 0) {
          inkLeft = Math.min(inkLeft, x * cell);
          inkRight = Math.max(inkRight, (x + 1) * cell);
        }
      }
    }
    if (inkRight === 0) return null;
    // Trim only independent decoy pixels, retaining a clear cell on both sides.
    const firstColumn = inkLeft / cell - 1;
    const width = inkRight - inkLeft + cell * 2;
    const rows = [];
    for (let y = 0; y < coarse.height; y++) {
      const cells = [];
      for (let column = 0; column < width / cell; column++) {
        const x = firstColumn + column;
        const alpha = x >= 0 && x < coarse.width ? coverage(x, y) : 0;
        cells.push(`color-mix(in srgb, ${context.color} ${alpha * 100}%, transparent) ${column * cell}px ${(column + 1) * cell}px`);
      }
      rows.push(`linear-gradient(90deg, ${cells.join(', ')})`);
    }
    return {
      image: rows.join(', '), width, height, baseline, cell,
      lineHeight: ascent + descent, paddingTop: padding, inkLeft: cell,
      // CSS tracking contributes to all eight native caret advances.
      letterSpacing: (inkRight - inkLeft - textWidth) / text.length,
    };
  }

  function create(contextElement) {
    const context = getComputedStyle(contextElement || document.body);
    const element = document.createElement('maskify-redaction');
    element.textContent = text;
    elements.add(element);
    const styles = {
      all: 'initial',
      display: 'inline-block',
      'white-space': 'nowrap',
      font: `${context.fontStyle} ${context.fontWeight} ${context.fontSize}/${context.lineHeight} ${context.fontFamily}`,
      direction: 'ltr',
      'user-select': 'text',
      color: 'transparent',
      '-webkit-text-fill-color': 'transparent',
      'background-color': 'transparent',
      'background-repeat': 'no-repeat',
    };
    if (matchMedia('(forced-colors: active)').matches) {
      styles.color = 'CanvasText';
      styles['-webkit-text-fill-color'] = 'CanvasText';
      styles['background-image'] = 'none';
      styles['background-color'] = 'Canvas';
    } else {
      let pattern;
      try {
        pattern = createPattern(context);
      } catch (error) {
        if (error.name !== 'SecurityError') throw error;
      }
      if (pattern) {
        styles.width = `${pattern.width}px`;
        styles.height = `${pattern.height}px`;
        styles['box-sizing'] = 'border-box';
        styles['padding-top'] = `${pattern.paddingTop}px`;
        styles['padding-left'] = `${pattern.inkLeft}px`;
        styles['line-height'] = `${pattern.lineHeight}px`;
        styles['letter-spacing'] = `${pattern.letterSpacing}px`;
        styles['vertical-align'] = `${pattern.baseline - pattern.height}px`;
        styles.overflow = 'hidden';
        styles['background-size'] = `${pattern.width}px ${pattern.cell}px`;
        styles['background-position'] = Array.from({ length: pattern.height / pattern.cell }, (_, row) =>
          `0 ${row * pattern.cell}px`).join(', ');
        styles['background-image'] = pattern.image;
      } else {
        console.warn('Maskify: canvas rendering is unavailable; using the ASCII redaction placeholder.');
        styles.color = context.color;
        styles['-webkit-text-fill-color'] = styles.color;
        styles['background-image'] = 'none';
      }
    }
    for (const [property, value] of Object.entries(styles)) {
      element.style.setProperty(property, value, 'important');
    }
    return element;
  }

  return { text, contains, create };
})();
