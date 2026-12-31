'use strict';

const MASKIFY_NAMES_BY_LOCALE = {
  en: MASKIFY_NAMES_EN,
  es: MASKIFY_NAMES_ES,
};
const _uiLanguage = (
  (typeof chrome !== 'undefined' &&
    chrome.i18n &&
    typeof chrome.i18n.getUILanguage === 'function' &&
    chrome.i18n.getUILanguage()) ||
  navigator.language ||
  'en'
);
const _lang = _uiLanguage.split('-')[0].toLowerCase();
const MASKIFY_NAMES = MASKIFY_NAMES_BY_LOCALE[_lang] || MASKIFY_NAMES_EN;

const replacements = new Set();

const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

function getSafeDomain(value) {
  return isValidDomain(value) ? value.trim().toLowerCase() : 'example.com';
}

chrome.runtime.onMessage.addListener(function (request, sender, sendResponse) {
  const fakeEmails = new Map();
  const originals = new Set();
  const domain = getSafeDomain(request.domain);
  const { addNumber = true, addLastInitial = false, showAsterisk = true } = request;
  const names = [...new Set(MASKIFY_NAMES)];
  const tiers = [{ initial: addLastInitial, number: addNumber }];
  if (!addLastInitial) tiers.push({ initial: true, number: addNumber });
  if (!addNumber) tiers.push({ initial: true, number: true });
  for (const tier of tiers) {
    tier.remaining = names.length * (tier.initial ? 26 : 1) * (tier.number ? 99 : 1);
    tier.indices = new Map();
  }
  let fallbackIndex = 100n;

  function getFakeEmail(baseEmail) {
    if (fakeEmails.has(baseEmail)) return fakeEmails.get(baseEmail);
    if (request.maskingStyle === 'redacted') {
      const emitted = MASKIFY_REDACTION.text;
      fakeEmails.set(baseEmail, emitted);
      return emitted;
    }

    for (const tier of tiers) {
      while (tier.remaining > 0) {
        // Sparse Fisher-Yates draws without replacement, even when randomness repeats.
        const slot = Math.floor(Math.random() * tier.remaining);
        let index = tier.indices.get(slot) ?? slot;
        const last = --tier.remaining;
        if (slot !== last) tier.indices.set(slot, tier.indices.get(last) ?? last);
        tier.indices.delete(last);

        const name = names[index % names.length];
        index = Math.floor(index / names.length);
        let localPart = name;
        if (tier.initial) {
          localPart += '_' + String.fromCharCode(97 + index % 26);
          index = Math.floor(index / 26);
        }
        if (tier.number) localPart += index + 1;

        const emitted = `${localPart}${showAsterisk ? '***' : ''}@${domain}`;
        if (replacements.has(emitted) || originals.has(emitted)) continue;
        replacements.add(emitted);
        fakeEmails.set(baseEmail, emitted);
        return emitted;
      }
    }

    // A marker alone cannot guarantee uniqueness after the finite pools run out.
    let emitted;
    do {
      emitted = `${names[0] || 'masked'}_a${fallbackIndex++}***@${domain}`;
    } while (replacements.has(emitted) || originals.has(emitted));
    replacements.add(emitted);
    fakeEmails.set(baseEmail, emitted);
    return emitted;
  }

  function replaceEmailAddresses() {
    const replace = str => str.replace(EMAIL_RE, match => {
      if (replacements.has(match)) return match;
      return getFakeEmail(match);
    });

    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null);
    const textNodes = [];
    let node;
    while ((node = walker.nextNode())) {
      if (node.parentElement?.closest('script, style, noscript, template, #maskify-toast') ||
          MASKIFY_REDACTION.contains(node)) continue;
      textNodes.push(node);
    }

    const anchors = document.querySelectorAll('a[href]');
    const fields = document.querySelectorAll('input, textarea');
    const collect = str => {
      for (const match of str.matchAll(EMAIL_RE)) originals.add(match[0]);
    };
    // Reserve every source before editing so a new mask cannot hide another original.
    textNodes.forEach(node => collect(node.nodeValue));
    anchors.forEach(a => collect(a.getAttribute('href') || ''));
    fields.forEach(field => {
      collect(field.value);
      collect(field.placeholder);
    });
    collect(document.title);

    textNodes.forEach(node => {
      const parent = node.parentElement;
      const richText = request.maskingStyle === 'redacted' && parent &&
        parent.namespaceURI === 'http://www.w3.org/1999/xhtml' &&
        !parent.closest('textarea, input, select, option') && !parent.isContentEditable;
      if (!richText) {
        node.nodeValue = replace(node.nodeValue);
        return;
      }
      const source = node.nodeValue;
      const fragment = document.createDocumentFragment();
      let offset = 0;
      for (const match of source.matchAll(EMAIL_RE)) {
        if (replacements.has(match[0])) continue;
        fragment.append(document.createTextNode(source.slice(offset, match.index)));
        getFakeEmail(match[0]);
        fragment.append(MASKIFY_REDACTION.create(parent));
        offset = match.index + match[0].length;
      }
      if (offset > 0) {
        fragment.append(document.createTextNode(source.slice(offset)));
        node.replaceWith(fragment);
      }
    });
    anchors.forEach(a => {
      const href = a.getAttribute('href');
      if (href) a.setAttribute('href', replace(href));
    });

    fields.forEach(field => {
      if (field.value) field.value = replace(field.value);
      if (field.placeholder) field.placeholder = replace(field.placeholder);
      if (request.maskingStyle === 'redacted' && field.defaultValue) {
        field.defaultValue = replace(field.defaultValue);
      }
    });

    const title = document.title;
    const maskedTitle = replace(title);
    if (maskedTitle !== title) document.title = maskedTitle;
  }

  function showToast(count) {
    const existing = document.getElementById('maskify-toast');
    if (existing) existing.remove();

    const toast = document.createElement('div');
    toast.id = 'maskify-toast';

    const icon = document.createElement('img');
    icon.src = chrome.runtime.getURL('icons/maskify32x32.png');
    Object.assign(icon.style, { width: '22px', height: '22px', flexShrink: '0' });

    const textBlock = document.createElement('div');

    const title = document.createElement('div');
    title.textContent = chrome.i18n.getMessage('toastTitle');
    Object.assign(title.style, {
      fontSize: '10px',
      fontWeight: '600',
      letterSpacing: '0.6px',
      textTransform: 'uppercase',
      opacity: '0.75',
      marginBottom: '3px',
      lineHeight: '1',
    });

    const label = document.createElement('div');
    if (count === 0) {
      label.textContent = chrome.i18n.getMessage('toastNoEmails');
    } else {
      label.textContent = chrome.i18n.getMessage(
        count === 1 ? 'toastSingular' : 'toastPlural',
        [String(count)]
      );
    }

    textBlock.appendChild(title);
    textBlock.appendChild(label);
    toast.appendChild(icon);
    toast.appendChild(textBlock);

    Object.assign(toast.style, {
      position: 'fixed',
      top: '20px',
      right: '20px',
      display: 'flex',
      alignItems: 'center',
      gap: '10px',
      padding: '12px 20px',
      background: count === 0 ? '#555' : '#0078d4',
      color: '#fff',
      borderRadius: '8px',
      fontSize: '15px',
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
      fontWeight: '500',
      boxShadow: '0 4px 16px rgba(0,0,0,0.3)',
      zIndex: '2147483647',
    });

    document.body.appendChild(toast);

    toast.animate([
      { opacity: 0, transform: 'translateY(-16px) scale(0.85)' },
      { opacity: 1, transform: 'translateY(5px) scale(1.03)', offset: 0.65 },
      { opacity: 1, transform: 'translateY(0) scale(1)' },
    ], { duration: 450, easing: 'ease-out' });

    setTimeout(() => {
      toast.animate([
        { opacity: 1, transform: 'translateY(0) scale(1)' },
        { opacity: 0, transform: 'translateY(-10px) scale(0.95)' },
      ], { duration: 200, easing: 'ease-in', fill: 'forwards' })
        .finished.then(() => toast.remove());
    }, 2500);
  }

  replaceEmailAddresses();
  showToast(fakeEmails.size);

  sendResponse({});
});
