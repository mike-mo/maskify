'use strict';

// Installed only in a temporary capture extension, never in shipped runtime.
function installCaptureFixture() {
  const spanish = chrome.i18n.getUILanguage().split('-')[0] === 'es';
  const names = spanish ? MASKIFY_NAMES_ES : MASKIFY_NAMES_EN;
  const targets = spanish ? ['luisa', 'javier'] : ['jade', 'ivan'];
  const numbers = spanish ? [96, 23] : [47, 84];
  let request = {};
  let draw = 0;
  chrome.runtime.onMessage.addListener(settings => {
    request = settings;
    draw = 0;
  });
  Math.random = () => {
    const index = draw++;
    if (index >= targets.length) return 0;
    const numbered = request.addNumber ?? true;
    const initial = request.addLastInitial ?? false;
    const slot = names.indexOf(targets[index]) +
      (numbered ? (numbers[index] - 1) * names.length * (initial ? 26 : 1) : 0);
    return (slot + 0.25) / (names.length * (numbered ? 99 : 1) * (initial ? 26 : 1) - index);
  };
}

function installPixelFixture() {
  let tile = 0;
  chrome.runtime.onMessage.addListener(() => { tile = 0; });
  const originalRandom = crypto.getRandomValues.bind(crypto);
  crypto.getRandomValues = array => {
    if (!(array instanceof Uint8Array) || array.length !== 10) return originalRandom(array);
    let seed = [0x851ec3, 0x729baf, 0x6a48de][tile++ % 3];
    for (let index = 0; index < array.length; index++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      array[index] = seed >>> 24;
    }
    return array;
  };
}

module.exports = { captureFixtureSource: (popup = false) =>
  `(${installPixelFixture.toString()})();${popup ? '' : `(${installCaptureFixture.toString()})();`}` };
