document.addEventListener('DOMContentLoaded', function () {
  document.getElementById('popupTitle').textContent        = chrome.i18n.getMessage('popupTitle');
  document.getElementById('popupDescription').textContent  = chrome.i18n.getMessage('popupDescription');
  document.getElementById('labelDomain').textContent       = chrome.i18n.getMessage('labelDomain');
  for (const id of ['labelMaskingStyle', 'styleFakeNames', 'styleRedacted']) {
    document.getElementById(id).textContent = chrome.i18n.getMessage(id);
  }
  document.getElementById('labelAddNumber').innerHTML      = chrome.i18n.getMessage('labelAddNumber');
  document.getElementById('labelAddLastInitial').innerHTML = chrome.i18n.getMessage('labelAddLastInitial');
  document.getElementById('labelShowAsterisk').textContent = chrome.i18n.getMessage('labelShowAsterisk');
  document.getElementById('labelPreview').textContent      = chrome.i18n.getMessage('labelPreview');
  document.getElementById('sendmessageid').textContent     = chrome.i18n.getMessage('buttonMask');
  document.getElementById('donateLink').textContent        = chrome.i18n.getMessage('donateLink');

  const domainInput = document.getElementById('domainInput');
  const addNumberInput = document.getElementById('addNumber');
  const addLastInitialInput = document.getElementById('addLastInitial');
  const showAsteriskInput = document.getElementById('showAsterisk');
  const previewAddress = document.getElementById('previewAddress');
  const maskingStyleInput = document.getElementById('maskingStyle');

  function updatePreview() {
    const redacted = maskingStyleInput.value === 'redacted';
    for (const input of [domainInput, addNumberInput, addLastInitialInput, showAsteriskInput]) {
      input.disabled = redacted;
    }
    const raw = domainInput.value.trim();
    const invalid = !redacted && !!raw && !isValidDomain(raw);
    domainInput.classList.toggle('invalid', invalid);
    if (redacted) {
      previewAddress.replaceChildren(MASKIFY_REDACTION.create(previewAddress));
      return;
    }
    const domain = raw && !invalid ? raw.toLowerCase() : 'example.com';
    const marker = showAsteriskInput.checked ? '***' : '';
    let localPart = chrome.i18n.getMessage('previewName');
    if (addLastInitialInput.checked) localPart += '_r';
    if (addNumberInput.checked) localPart += '7';
    previewAddress.textContent = `${localPart}${marker}@${domain}`;
  }

  domainInput.addEventListener('input', updatePreview);
  addNumberInput.addEventListener('change', updatePreview);
  addLastInitialInput.addEventListener('change', updatePreview);
  showAsteriskInput.addEventListener('change', updatePreview);
  maskingStyleInput.addEventListener('change', updatePreview);

  let maskCount = 0;

  chrome.storage.sync.get({ domain: '', addNumber: true, addLastInitial: false, showAsterisk: true, maskingStyle: 'fakeNames', maskCount: 0 }, function (data) {
    domainInput.value = data.domain;
    addNumberInput.checked = data.addNumber;
    addLastInitialInput.checked = data.addLastInitial;
    showAsteriskInput.checked = data.showAsterisk;
    maskingStyleInput.value = data.maskingStyle === 'redacted' ? 'redacted' : 'fakeNames';
    maskCount = data.maskCount;
    if (maskCount >= 2) document.getElementById('donateLink').classList.add('visible');
    updatePreview();
  });

  const sendMessageId = document.getElementById('sendmessageid');
  if (sendMessageId) {
    sendMessageId.onclick = function () {
      const raw = domainInput.value.trim();
      const storedDomain = raw && isValidDomain(raw) ? raw.toLowerCase() : '';
      const domain = storedDomain || 'example.com';
      const addNumber = addNumberInput.checked;
      const addLastInitial = addLastInitialInput.checked;
      const showAsterisk = showAsteriskInput.checked;
      const maskingStyle = maskingStyleInput.value;

      chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
        chrome.tabs.sendMessage(tabs[0].id, { domain, addNumber, addLastInitial, showAsterisk, maskingStyle }, function () {
          const newCount = !chrome.runtime.lastError ? maskCount + 1 : maskCount;
          chrome.storage.sync.set({ domain: storedDomain, addNumber, addLastInitial, showAsterisk, maskingStyle, maskCount: newCount });
          window.close();
        });
      });
    };
  }
});
