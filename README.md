<img src="icons/maskify128x128.png" alt="Maskify logo: a blue envelope with an asterisk seal" width="64" height="64" align="right">

# Maskify

[![Edge Add-ons](https://img.shields.io/badge/Edge_Add--ons-available-0078D4?logo=microsoftedge&logoColor=white)](https://microsoftedge.microsoft.com/addons/detail/ahlpkipagblmbjceamojfdomdmcmcpgc) [![Firefox Add-ons](https://img.shields.io/badge/Firefox_Add--ons-available-FF7139?logo=firefoxbrowser&logoColor=white)](https://addons.mozilla.org/addon/maskify/) [![GitHub release](https://img.shields.io/github/v/release/mike-mo/maskify?logo=github)](https://github.com/mike-mo/maskify/releases) ![Manifest V3](https://img.shields.io/badge/Manifest-V3-blue?logo=googlechrome) [![Buy Me a Coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-ffdd00?logo=buy-me-a-coffee&logoColor=black)](https://buymeacoffee.com/mikemo)

A Chrome, Edge, and Firefox extension that replaces email addresses on the current page with made-up ones for screen sharing and recordings.

[![Before and after Maskify: fictional team email addresses are replaced with made-up addresses at example.com, while names and roles stay unchanged. Repeated addresses share a replacement.](screenshots/en/01-result.png)](screenshots/en/01-result.png)

If Maskify has been useful to you, consider [buying me a coffee ☕](https://buymeacoffee.com/mikemo) or [donating via Stripe](https://donate.stripe.com/3cIeVd8iSbCo2VGeKxenS01) to help keep the project going.

## What it does

Click **Mask Emails** in the popup to replace email addresses on the current page with made-up ones, such as `alice7***@example.com`. Repeated addresses get the same replacement during that action. A notification in the top-right corner shows how many different addresses were replaced.

In Fake Names mode, different addresses get distinct replacements. If your preferred format runs out
of combinations, Maskify adds initials, then numbers as needed. After those
combinations run out, it uses a unique numbered replacement with `***`.

Replacements use `example.com` by default. You can choose a different domain in the popup.

Maskify replaces email addresses in page text, the current tab's title, email links, and form fields, including filled-in values and placeholders.

## Installation

### Install from a browser store

Install the published version from [Microsoft Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/ahlpkipagblmbjceamojfdomdmcmcpgc) or [Firefox Add-ons](https://addons.mozilla.org/addon/maskify/).

You do not need to download this repository for a browser store installation. Maskify is not available in the Chrome Web Store yet.

### Install from source (testing or development)

The following steps are optional and only needed for testing or development.

#### Chrome and Edge (unpacked)

1. Clone or download this repository.
2. Open Chrome or Edge and navigate to the extensions page (`chrome://extensions` or `edge://extensions`).
3. Enable **Developer mode**.
4. Click **Load unpacked** and select the root folder of this repository.

#### Firefox (temporary)

For testing on desktop Firefox 140 or later:

1. Follow the [Firefox package build instructions](docs/RELEASING.md#package-and-verify-locally).
2. Open `about:debugging#/runtime/this-firefox` and choose **Load Temporary Add-on**.
3. Select `dist/firefox/maskify-firefox.zip`.
4. Allow site access and refresh existing tabs.

Temporary installs disappear when Firefox exits; permanent installation requires Mozilla signing.

## Usage

Open a web page, click the Maskify icon in the toolbar, then click **Mask Emails**. You can also press **Alt+Shift+M** to mask the current page using your saved preferences.

The popup has a few options for controlling how replacements look:

- **Masking style**: use **Fake Names** (default), or **Redacted** for pixelated decoy lettering that does not reveal the original email length or character shapes
- **Domain**: choose a domain for the addresses, or leave it blank to use `example.com`
- **Add number**: appends a random number to the name (e.g. `alice7`)
- **Add random initial**: appends an underscore and a random letter (e.g. `alice_r`)
- **Mark replacements with \*\*\***: adds `***` so you can recognize the maskified addresses

The preview shows the address format as you change the options. Clicking **Mask Emails** masks addresses on the current page using that format and saves your preferences for next time.

Redacted mode ignores the domain, number, initial and `***` options without
discarding their saved values. The shortcut uses the saved style too. Both
styles cover the same page locations and count different original addresses.
Mosaics contain only `########`, which you can select and copy as ASCII text.
Hash text shares the decorative baseline and spans the synthetic ink with adjusted
spacing. Native selection still uses font glyph metrics, not individual pixel cells.
Inputs, textareas, tab titles, link destinations, editable text and other
markup that cannot safely host tiles use plain `########` instead. High-contrast
mode also displays the placeholder text.
Each tile pixelates independently generated `local@domain.tld`-shaped nonsense
into coarse cells on a transparent background. The decoy always contains 12
characters, including one `@` and one dot, unrelated to the original address.
Cells scale with the font (4 pixels at 16px text,
with a 2-pixel minimum), so display text stays coarse too.
Lettering matches the surrounding font family,
size, weight, style and text color, including color opacity. Tile width follows
the generated decoy's ink with one clear pixel cell on each side, not the original
address or its length. Recovering decoy letters would
reveal only the synthetic address.
Patterns are generated once and remain stable after insertion. No original email
is rendered or stored in the tile. If canvas rendering is unavailable or blocked,
the tile displays plain hashes. CSS cells need no image URLs.
Tiles may change the page layout. Font/color matching happens once; reload and
mask again after changing the page's theme or fonts.
Redaction placeholders are not valid email addresses, so review form values and email
links before using them. Reload the page to restore original content or change
the style of content that is already masked.

The interface follows your browser language, using English or Spanish.

If you loaded or reloaded the extension while a tab was open, refresh that tab before using Maskify.

Try the [test page](https://mike-mo.github.io/maskify/testpage.html) with the extension installed and activated to check masking.

Masking runs when you activate it. If the page loads more content afterward, run Maskify again and review the result.

Maskify changes email-link destinations and form values on the page. Check forms before submitting them. It does not redact names or other personal details, and it cannot mask email addresses inside images.

Replacement addresses are placeholders, not real mailboxes or email aliases.
`example.com` is reserved for documentation by [RFC 2606](https://www.rfc-editor.org/rfc/rfc2606).

## Documentation

| Guide | Contents |
| --- | --- |
| [Development](docs/DEVELOPING.md) | How masking works, tests, screenshot capture, icons and listing previews |
| [Releasing](docs/RELEASING.md) | Workflow responsibilities, package builds, generated store artifacts and publishing approvals |
| [Store copy](docs/store-assets.md) | Approved English/Spanish descriptions, search terms, certification notes and creative brief |

See the [screenshot gallery](screenshots/index.html) for examples.

For a Chrome Web Store **extension ZIP**, follow the
[Chrome packaging and submission guide](docs/CHROME.md). Run
`npm --prefix scripts run chrome:build -- maskify-chrome.zip`, then
`npm --prefix scripts run chrome:check -- maskify-chrome.zip`.
This uses the approved Chrome-specific padded icon without changing Edge's
package. The separate `maskify-chrome-assets.zip` is listing material only.

## Privacy

Maskify processes page content in your browser. It saves preferences and a masking-action count in browser sync storage. Your browser handles any syncing across devices. See the [privacy policy](https://mike-mo.github.io/maskify/privacy.html) for details.

## License

Free for personal, non-commercial use with attribution. Commercial use requires a written agreement. See [LICENSE](LICENSE) for details.
