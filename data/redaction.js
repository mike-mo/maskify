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

  function createPattern() {
    const random = crypto.getRandomValues(new Uint8Array(20 * 3 + 32 * 6));
    const clusters = Array.from({ length: 20 }, (_, index) => ({
      x: random[index * 3] % 32,
      y: random[index * 3 + 1] % 6,
      shade: 45 + random[index * 3 + 2] % 176,
    }));
    const rows = [];
    for (let y = 0; y < 6; y++) {
      const cells = [];
      for (let x = 0; x < 32; x++) {
        let nearest = clusters[0];
        let distance = Infinity;
        for (const cluster of clusters) {
          const candidate = (x - cluster.x) ** 2 + (y - cluster.y) ** 2;
          if (candidate < distance) {
            nearest = cluster;
            distance = candidate;
          }
        }
        const shade = nearest.shade + random[60 + y * 32 + x] % 25 - 12;
        cells.push(`rgb(${shade}, ${shade}, ${shade}) ${x * 4}px ${(x + 1) * 4}px`);
      }
      rows.push(`linear-gradient(90deg, ${cells.join(', ')})`);
    }
    return rows.join(', ');
  }

  function create() {
    const element = document.createElement('maskify-redaction');
    element.textContent = text;
    elements.add(element);
    const styles = {
      all: 'initial',
      display: 'inline-block',
      width: '128px',
      height: '24px',
      'vertical-align': 'middle',
      overflow: 'hidden',
      'white-space': 'nowrap',
      font: '16px/24px monospace',
      'letter-spacing': '4px',
      direction: 'ltr',
      'user-select': 'text',
      color: 'transparent',
      '-webkit-text-fill-color': 'transparent',
      'background-color': '#808080',
      'background-size': '128px 4px',
      'background-position': '0 0, 0 4px, 0 8px, 0 12px, 0 16px, 0 20px',
      'background-repeat': 'no-repeat',
    };
    if (matchMedia('(forced-colors: active)').matches) {
      styles.color = 'CanvasText';
      styles['-webkit-text-fill-color'] = 'CanvasText';
      styles['background-image'] = 'none';
      styles['background-color'] = 'Canvas';
    } else {
      styles['background-image'] = createPattern();
    }
    for (const [property, value] of Object.entries(styles)) {
      element.style.setProperty(property, value, 'important');
    }
    return element;
  }

  return { text, contains, create };
})();
