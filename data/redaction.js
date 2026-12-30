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

  function createPattern(contextElement) {
    const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
    const random = crypto.getRandomValues(new Uint8Array(12));
    const decoy = Array.from(random, value => alphabet[value % alphabet.length]).join('');
    const source = document.createElement('canvas');
    source.width = 512;
    source.height = 112;
    const sourceContext = source.getContext('2d');
    const coarse = document.createElement('canvas');
    coarse.width = 32;
    coarse.height = 7;
    const coarseContext = coarse.getContext('2d');
    if (!sourceContext || !coarseContext) return null;

    sourceContext.fillStyle = getComputedStyle(contextElement || document.body).color;
    sourceContext.fillRect(0, 0, 1, 1);
    const [red, green, blue] = sourceContext.getImageData(0, 0, 1, 1).data;
    const shade = red * 0.2126 + green * 0.7152 + blue * 0.0722 > 160 ? 235 : 34;
    sourceContext.clearRect(0, 0, source.width, source.height);
    sourceContext.scale(4, 4);
    sourceContext.font = '17px monospace';
    sourceContext.fillStyle = '#000';
    sourceContext.fillText(decoy, 3, 20);
    coarseContext.imageSmoothingEnabled = true;
    coarseContext.imageSmoothingQuality = 'high';
    coarseContext.drawImage(source, 0, 0, coarse.width, coarse.height);
    const pixels = coarseContext.getImageData(0, 0, coarse.width, coarse.height).data;
    const rows = [];
    for (let y = 0; y < 7; y++) {
      const cells = [];
      for (let x = 0; x < 32; x++) {
        const alpha = Math.min(255, Math.round(pixels[(y * 32 + x) * 4 + 3] * 1.8 / 64) * 64) / 255;
        cells.push(`rgba(${shade}, ${shade}, ${shade}, ${alpha}) ${x * 4}px ${(x + 1) * 4}px`);
      }
      rows.push(`linear-gradient(90deg, ${cells.join(', ')})`);
    }
    return rows.join(', ');
  }

  function create(contextElement) {
    const element = document.createElement('maskify-redaction');
    element.textContent = text;
    elements.add(element);
    const styles = {
      all: 'initial',
      display: 'inline-block',
      width: '128px',
      height: '28px',
      'vertical-align': 'middle',
      overflow: 'hidden',
      'white-space': 'nowrap',
      font: '16px/28px monospace',
      'letter-spacing': '4px',
      direction: 'ltr',
      'user-select': 'text',
      color: 'transparent',
      '-webkit-text-fill-color': 'transparent',
      'background-color': 'transparent',
      'background-size': '128px 4px',
      'background-position': '0 0, 0 4px, 0 8px, 0 12px, 0 16px, 0 20px, 0 24px',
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
        pattern = createPattern(contextElement);
      } catch (error) {
        if (error.name !== 'SecurityError') throw error;
      }
      if (pattern) {
        styles['background-image'] = pattern;
      } else {
        console.warn('Maskify: canvas rendering is unavailable; using the ASCII redaction placeholder.');
        styles.color = getComputedStyle(contextElement || document.body).color;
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
