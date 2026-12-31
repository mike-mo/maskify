'use strict';

const fs = require('node:fs');
const path = require('node:path');

const COMPOSED = [
  { key: 'result', file: '01-result.png', title: 'Mask emails before you share' },
  { key: 'styles', file: '02-styles.png', title: 'Three ways to hide email addresses' },
  { key: 'coverage', file: '03-coverage.png', title: 'Not just the text on the page' },
  { key: 'controls', file: '04-controls.png', title: 'Choose how replacements look' },
];
const PREVIOUS_COMPOSED = [
  COMPOSED[0],
  { key: 'coverage', file: '02-coverage.png', title: 'Not just the text on the page' },
  { key: 'controls', file: '03-controls.png', title: 'Choose how replacements look' },
];
const LEGACY = [
  { file: 'popup.png', title: 'Popup' },
  { file: 'testpage.png', title: 'Test page' },
];

function selectAssets(root) {
  const locales = fs.readdirSync(path.join(root, '_locales'))
    .filter(locale => fs.statSync(path.join(root, '_locales', locale)).isDirectory())
    .sort();
  if (!locales.includes('en')) throw new Error('English screenshots are required for release notes');
  const exists = (locale, file) => fs.existsSync(path.join(root, 'screenshots', locale, file));
  const modern = locales.some(locale => COMPOSED.slice(1).some(({ file }) => exists(locale, file)));
  const previous = locales.some(locale => PREVIOUS_COMPOSED.slice(1).some(({ file }) => exists(locale, file)));
  const composed = modern || previous || locales.some(locale => exists(locale, COMPOSED[0].file));
  const frames = composed ? !modern && previous ? PREVIOUS_COMPOSED : COMPOSED : LEGACY;
  const missing = locales.flatMap(locale => frames
    .filter(({ file }) => !exists(locale, file))
    .map(({ file }) => `${locale}/${file}`));
  if (missing.length) throw new Error(`Incomplete ${composed ? 'composed' : 'legacy'} screenshots: ${missing.join(', ')}`);
  return {
    generation: composed ? 'composed' : 'legacy',
    files: locales.flatMap(locale => frames.map(({ file }) => `screenshots/${locale}/${file}`)),
    english: frames.map(({ file, title }) => ({
      path: `screenshots/en/${file}`,
      asset: `en-${file}`,
      title,
    })),
  };
}

if (require.main === module) {
  try {
    console.log(JSON.stringify(selectAssets(path.resolve(process.argv[2] || path.join(__dirname, '..')))));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { COMPOSED, selectAssets };
