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
      'background-color': '#203e55',
      'background-image': 'linear-gradient(90deg, #849cac 25%, transparent 25%), linear-gradient(90deg, transparent 50%, #4c6c80 50%, #4c6c80 75%, transparent 75%), linear-gradient(90deg, #2e526b 50%, #152f43 50%)',
      'background-size': '32px 8px, 32px 8px, 16px 8px',
      'background-position': '8px 8px, 0 16px, 0 0',
      'background-repeat': 'repeat-x, repeat-x, repeat',
    };
    if (matchMedia('(forced-colors: active)').matches) {
      styles.color = 'CanvasText';
      styles['-webkit-text-fill-color'] = 'CanvasText';
      styles['background-image'] = 'none';
      styles['background-color'] = 'Canvas';
    }
    for (const [property, value] of Object.entries(styles)) {
      element.style.setProperty(property, value, 'important');
    }
    return element;
  }

  return { text, contains, create };
})();
