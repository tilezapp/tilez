# What Tilez uses from others

Tilez itself is under the [Apache License 2.0](LICENSE), but for [its name and logo](BRANDING.md). This page lists what is not Tilez's own. [NOTICE](NOTICE) names py-uconnect, which is under that license too. The app shows the licenses in its settings, under **Licenses**.

## In this repository

| What | Where | License |
|---|---|---|
| Icons of [Font Awesome Free](https://fontawesome.com) | `packages/tiles/src/view/icon_sets` | CC BY 4.0 for the icons; [its license](packages/tiles/src/view/icon_sets/LICENSE.txt) |
| The font [Titillium Web](https://fonts.google.com/specimen/Titillium+Web) | `apps/app/src/assets/fonts` | [SIL Open Font License 1.1](apps/app/src/assets/fonts/OFL.txt) |
| [Gradle](https://gradle.org)'s wrapper | `apps/android` | Apache License 2.0 |
| The ESPHome driver's messages follow [aioesphomeapi](https://github.com/esphome/aioesphomeapi) | `packages/drivers/src/esphome_messages.ts` and the files beside it | MIT, below |

aioesphomeapi's license:

```
Copyright (c) 2018 Otto Winter

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## In the apps

The packages below are installed when Tilez is built, and are part of the apps or of Tilez Hub. Each comes with its own license text.

The Windows and Mac apps also contain [Electron](https://www.electronjs.org) (MIT) with Chromium and Node.js. The Android app contains AndroidX WebKit and [OkHttp](https://square.github.io/okhttp/) (Apache License 2.0). The image of Tilez Hub contains Node.js, Debian packages and Chromium.

| Package | Version | License |
|---|---|---|
| [@ark-ui/react](https://ark-ui.com) | 5.39.0 | MIT |
| [@babel/code-frame](https://babel.dev/docs/en/next/babel-code-frame) | 7.29.7 | MIT |
| [@babel/generator](https://babel.dev/docs/en/next/babel-generator) | 7.29.8 | MIT |
| [@babel/helper-globals](https://github.com/babel/babel#readme) | 7.29.7 | MIT |
| [@babel/helper-module-imports](https://babel.dev/docs/en/next/babel-helper-module-imports) | 7.29.7 | MIT |
| [@babel/helper-string-parser](https://babel.dev/docs/en/next/babel-helper-string-parser) | 7.29.7 | MIT |
| [@babel/helper-validator-identifier](https://github.com/babel/babel#readme) | 7.29.7 | MIT |
| [@babel/parser](https://babel.dev/docs/en/next/babel-parser) | 7.29.9 | MIT |
| [@babel/runtime](https://babel.dev/docs/en/next/babel-runtime) | 7.29.10 | MIT |
| [@babel/template](https://babel.dev/docs/en/next/babel-template) | 7.29.7 | MIT |
| [@babel/traverse](https://babel.dev/docs/en/next/babel-traverse) | 7.29.10 | MIT |
| [@babel/types](https://babel.dev/docs/en/next/babel-types) | 7.29.8 | MIT |
| [@chakra-ui/react](https://chakra-ui.com/) | 3.37.0 | MIT |
| @codemirror/autocomplete | 6.20.3 | MIT |
| @codemirror/commands | 6.11.1 | MIT |
| [@codemirror/lang-json](https://github.com/codemirror/lang-json#readme) | 6.0.2 | MIT |
| @codemirror/language | 6.13.1 | MIT |
| @codemirror/lint | 6.9.7 | MIT |
| @codemirror/search | 6.7.2 | MIT |
| @codemirror/state | 6.7.6 | MIT |
| @codemirror/streamparser | 6.0.0 | MIT |
| [@codemirror/theme-one-dark](https://github.com/codemirror/theme-one-dark#readme) | 6.1.3 | MIT |
| @codemirror/view | 6.43.14 | MIT |
| [@emotion/babel-plugin](https://emotion.sh) | 11.13.5 | MIT |
| [@emotion/cache](https://github.com/emotion-js/emotion/tree/main#readme) | 11.14.0 | MIT |
| [@emotion/hash](https://github.com/emotion-js/emotion/tree/main#readme) | 0.9.2 | MIT |
| [@emotion/is-prop-valid](https://github.com/emotion-js/emotion/tree/main#readme) | 1.4.0 | MIT |
| [@emotion/memoize](https://github.com/emotion-js/emotion/tree/main#readme) | 0.9.0 | MIT |
| [@emotion/react](https://github.com/emotion-js/emotion/tree/main#readme) | 11.14.0 | MIT |
| [@emotion/serialize](https://github.com/emotion-js/emotion/tree/main#readme) | 1.3.3 | MIT |
| [@emotion/sheet](https://github.com/emotion-js/emotion/tree/main#readme) | 1.4.0 | MIT |
| [@emotion/styled](https://github.com/emotion-js/emotion/tree/main#readme) | 11.14.1 | MIT |
| [@emotion/unitless](https://github.com/emotion-js/emotion/tree/main#readme) | 0.10.0 | MIT |
| [@emotion/use-insertion-effect-with-fallbacks](https://github.com/emotion-js/emotion/tree/main#readme) | 1.2.0 | MIT |
| [@emotion/utils](https://github.com/emotion-js/emotion/tree/main#readme) | 1.4.2 | MIT |
| [@emotion/weak-memoize](https://github.com/emotion-js/emotion/tree/main#readme) | 0.4.0 | MIT |
| [@fastify/ajv-compiler](https://github.com/fastify/ajv-compiler#readme) | 4.0.7 | MIT |
| [@fastify/deepmerge](https://github.com/fastify/deepmerge#readme) | 3.2.4 | MIT |
| [@fastify/error](https://github.com/fastify/fastify-error#readme) | 4.2.1 | MIT |
| [@fastify/fast-json-stringify-compiler](https://github.com/fastify/fast-json-stringify-compiler#readme) | 5.1.1 | MIT |
| [@fastify/forwarded](https://github.com/fastify/forwarded#readme) | 3.1.2 | MIT |
| [@fastify/merge-json-schemas](https://github.com/fastify/merge-json-schemas#readme) | 0.2.2 | MIT |
| [@fastify/proxy-addr](https://github.com/fastify/proxy-addr#readme) | 5.1.2 | MIT |
| [@floating-ui/core](https://floating-ui.com) | 1.8.0 | MIT |
| [@floating-ui/dom](https://floating-ui.com) | 1.8.0 | MIT |
| [@floating-ui/utils](https://floating-ui.com) | 0.2.12 | MIT |
| [@internationalized/date](https://github.com/adobe/react-spectrum/tree/main#readme) | 3.12.3 | Apache-2.0 |
| [@internationalized/number](https://github.com/adobe/react-spectrum#readme) | 3.6.7 | Apache-2.0 |
| [@jridgewell/gen-mapping](https://github.com/jridgewell/sourcemaps/tree/main/packages/gen-mapping) | 0.3.13 | MIT |
| [@jridgewell/resolve-uri](https://github.com/jridgewell/resolve-uri#readme) | 3.1.2 | MIT |
| [@jridgewell/sourcemap-codec](https://github.com/jridgewell/sourcemaps/tree/main/packages/sourcemap-codec) | 1.6.0 | MIT |
| [@jridgewell/trace-mapping](https://github.com/jridgewell/sourcemaps/tree/main/packages/trace-mapping) | 0.3.31 | MIT |
| [@kurkle/color](https://github.com/kurkle/color#readme) | 0.3.4 | MIT |
| [@leichtgewicht/ip-codec](https://github.com/martinheidegger/ip-codec#readme) | 2.0.5 | MIT |
| @lezer/common | 1.5.3 | MIT |
| @lezer/highlight | 1.2.5 | MIT |
| [@lezer/json](https://github.com/lezer-parser/json#readme) | 1.0.3 | MIT |
| @lezer/lr | 1.4.11 | MIT |
| [@marijn/find-cluster-break](https://code.haverbeke.berlin/marijn/find-cluster-break) | 1.0.4 | MIT |
| [@noble/ciphers](https://paulmillr.com/noble/) | 2.4.0 | MIT |
| [@noble/curves](https://paulmillr.com/noble/) | 2.4.0 | MIT |
| [@noble/hashes](https://paulmillr.com/noble/) | 2.4.0 | MIT |
| [@pandacss/is-valid-prop](https://panda-css.com) | 1.12.1 | MIT |
| [@pinojs/redact](https://github.com/pinojs/redact#readme) | 0.4.0 | MIT |
| [@swc/helpers](https://swc.rs) | 0.5.23 | Apache-2.0 |
| [@tanstack/query-core](https://tanstack.com/query) | 5.104.2 | MIT |
| [@tanstack/react-query](https://tanstack.com/query) | 5.104.2 | MIT |
| [@types/parse-json](https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/parse-json) | 4.0.2 | MIT |
| [@types/react](https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/react) | 19.3.0 | MIT |
| [@zag-js/accordion](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/anatomy](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/angle-slider](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/aria-hidden](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/async-list](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/auto-resize](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/avatar](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/carousel](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/cascade-select](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/checkbox](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/clipboard](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/collapsible](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/collection](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/color-picker](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/color-utils](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/combobox](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/core](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/date-input](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/date-picker](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/date-utils](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/dialog](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/dismissable](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/dom-query](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/drawer](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/editable](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/file-upload](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/file-utils](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/floating-panel](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/focus-trap](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/focus-visible](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/highlight-word](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/hotkeys](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/hover-card](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/i18n-utils](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/image-cropper](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/interact-outside](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/json-tree-utils](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/listbox](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/live-region](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/marquee](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/menu](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/navigation-menu](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/number-input](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/pagination](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/password-input](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/pin-input](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/popover](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/popper](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/presence](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/progress](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/qr-code](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/radio-group](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/rating-group](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/react](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/rect-utils](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/remove-scroll](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/scroll-area](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/scroll-snap](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/select](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/signature-pad](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/slider](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/splitter](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/steps](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/store](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/switch](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/tabs](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/tags-input](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/timer](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/toast](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/toc](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/toggle](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/toggle-group](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/tooltip](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/tour](https://zagjs.com/components/tour) | 1.43.3 | MIT |
| [@zag-js/tree-view](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/types](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [@zag-js/utils](https://github.com/chakra-ui/zag#readme) | 1.43.3 | MIT |
| [abstract-logging](https://github.com/jsumners/abstract-logging#readme) | 2.0.1 | MIT |
| [ajv](https://ajv.js.org) | 8.20.0 | MIT |
| [ajv-formats](https://github.com/ajv-validator/ajv-formats#readme) | 3.0.1 | MIT |
| [atomic-sleep](https://github.com/davidmarkclements/atomic-sleep#readme) | 1.0.0 | MIT |
| [avvio](https://github.com/fastify/avvio#readme) | 9.3.1 | MIT |
| [babel-plugin-macros](https://github.com/kentcdodds/babel-plugin-macros#readme) | 3.1.0 | MIT |
| [callsites](https://github.com/sindresorhus/callsites#readme) | 3.1.0 | MIT |
| [chart.js](https://www.chartjs.org) | 4.6.1 | MIT |
| [codemirror](https://github.com/codemirror/basic-setup#readme) | 6.0.2 | MIT |
| [convert-source-map](https://github.com/thlorenz/convert-source-map) | 1.9.0 | MIT |
| [cookie](https://github.com/jshttp/cookie#readme) | 2.0.1 | MIT |
| [cosmiconfig](https://github.com/davidtheclark/cosmiconfig#readme) | 7.1.0 | MIT |
| [crelt](https://code.haverbeke.berlin/marijn/crelt) | 1.0.7 | MIT |
| [csstype](https://github.com/frenic/csstype#readme) | 3.2.3 | MIT |
| [debug](https://github.com/debug-js/debug#readme) | 4.4.3 | MIT |
| [dequal](https://github.com/lukeed/dequal#readme) | 2.0.3 | MIT |
| [dns-packet](https://github.com/mafintosh/dns-packet) | 5.6.1 | MIT |
| [error-ex](https://github.com/qix-/node-error-ex#readme) | 1.3.4 | MIT |
| [es-errors](https://github.com/ljharb/es-errors#readme) | 1.3.0 | MIT |
| [escape-string-regexp](https://github.com/sindresorhus/escape-string-regexp#readme) | 4.0.0 | MIT |
| [fast-decode-uri-component](https://github.com/delvedor/fast-decode-uri-component#readme) | 1.0.1 | MIT |
| [fast-deep-equal](https://github.com/epoberezkin/fast-deep-equal#readme) | 3.1.3 | MIT |
| [fast-json-stringify](https://github.com/fastify/fast-json-stringify#readme) | 7.2.0 | MIT |
| [fast-querystring](https://github.com/anonrig/fast-querystring#readme) | 1.1.2 | MIT |
| [fast-uri](https://github.com/fastify/fast-uri) | 3.1.9, 4.2.3 | BSD-3-Clause |
| [fastify](https://fastify.dev/) | 5.12.7 | MIT |
| [fastq](https://github.com/mcollina/fastq#readme) | 1.20.3 | ISC |
| [find-my-way](https://github.com/delvedor/find-my-way#readme) | 9.10.0 | MIT |
| [find-root](https://github.com/js-n/find-root#readme) | 1.1.0 | MIT |
| [function-bind](https://github.com/Raynos/function-bind) | 1.1.2 | MIT |
| [hasown](https://github.com/inspect-js/hasOwn#readme) | 2.0.4 | MIT |
| [hoist-non-react-statics](https://github.com/mridgway/hoist-non-react-statics#readme) | 3.3.2 | BSD-3-Clause |
| [import-fresh](https://github.com/sindresorhus/import-fresh#readme) | 3.3.1 | MIT |
| [ipaddr.js](https://github.com/whitequark/ipaddr.js#readme) | 2.5.0 | MIT |
| [is-arrayish](https://github.com/qix-/node-is-arrayish#readme) | 0.2.1 | MIT |
| [is-core-module](https://github.com/inspect-js/is-core-module) | 2.17.0 | MIT |
| [js-tokens](https://github.com/lydell/js-tokens#readme) | 4.0.0 | MIT |
| [jsesc](https://mths.be/jsesc) | 3.1.0 | MIT |
| [json-parse-even-better-errors](https://github.com/npm/json-parse-even-better-errors#readme) | 2.3.1 | MIT |
| [json-schema-ref-resolver](https://github.com/fastify/json-schema-ref-resolver#readme) | 3.0.1 | MIT |
| [json-schema-traverse](https://github.com/epoberezkin/json-schema-traverse#readme) | 1.0.0 | MIT |
| [light-my-request](https://github.com/fastify/light-my-request#readme) | 6.8.0 | BSD-3-Clause |
| [lines-and-columns](https://github.com/eventualbuddha/lines-and-columns#readme) | 1.2.4 | MIT |
| [ms](https://github.com/vercel/ms#readme) | 2.1.3 | MIT |
| [on-exit-leak-free](https://github.com/mcollina/on-exit-or-gc#readme) | 2.1.2 | MIT |
| [parent-module](https://github.com/sindresorhus/parent-module#readme) | 1.0.1 | MIT |
| [parse-json](https://github.com/sindresorhus/parse-json#readme) | 5.2.0 | MIT |
| [path-parse](https://github.com/jbgutierrez/path-parse#readme) | 1.0.7 | MIT |
| [path-type](https://github.com/sindresorhus/path-type#readme) | 4.0.0 | MIT |
| [perfect-freehand](https://github.com/steveruizok/perfect-freehand#readme) | 1.2.3 | MIT |
| [picocolors](https://github.com/alexeyraspopov/picocolors#readme) | 1.1.1 | ISC |
| [pino](https://getpino.io) | 10.4.0 | MIT |
| [pino-abstract-transport](https://github.com/pinojs/pino-abstract-transport#readme) | 3.0.0 | MIT |
| [pino-std-serializers](https://github.com/pinojs/pino-std-serializers#readme) | 7.1.0 | MIT |
| [process-warning](https://github.com/fastify/fastify-warning#readme) | 5.1.1 | MIT |
| [proxy-compare](https://github.com/dai-shi/proxy-compare#readme) | 3.0.1 | MIT |
| [proxy-memoize](https://github.com/dai-shi/proxy-memoize#readme) | 3.0.1 | MIT |
| [quick-format-unescaped](https://github.com/davidmarkclements/quick-format#readme) | 4.0.4 | MIT |
| [react](https://react.dev/) | 19.3.0 | MIT |
| [react-dom](https://react.dev/) | 19.3.0 | MIT |
| [react-is](https://reactjs.org/) | 16.13.1 | MIT |
| [real-require](https://github.com/pinojs/real-require) | 1.0.0 | MIT |
| [require-from-string](https://github.com/floatdrop/require-from-string#readme) | 2.0.2 | MIT |
| [resolve](https://github.com/browserify/resolve#readme) | 1.22.13 | MIT |
| [resolve-from](https://github.com/sindresorhus/resolve-from#readme) | 4.0.0 | MIT |
| [ret](https://github.com/fent/ret.js#readme) | 0.5.1 | MIT |
| [reusify](https://github.com/mcollina/reusify#readme) | 1.1.0 | MIT |
| [rfdc](https://github.com/davidmarkclements/rfdc#readme) | 1.4.1 | MIT |
| [safe-regex2](https://github.com/fastify/safe-regex2) | 5.1.2 | MIT |
| [safe-stable-stringify](https://github.com/BridgeAR/safe-stable-stringify#readme) | 2.5.0 | MIT |
| [scheduler](https://react.dev/) | 0.28.0 | MIT |
| [secure-json-parse](https://github.com/fastify/secure-json-parse#readme) | 4.1.1 | BSD-3-Clause |
| [semver](https://github.com/npm/node-semver#readme) | 7.8.5 | ISC |
| [set-cookie-parser](https://github.com/nfriedly/set-cookie-parser) | 3.2.1 | MIT |
| [sonic-boom](https://github.com/pinojs/sonic-boom#readme) | 4.2.1 | MIT |
| [source-map](https://github.com/mozilla/source-map) | 0.5.7 | BSD-3-Clause |
| [split2](https://github.com/mcollina/split2#readme) | 4.2.0 | ISC |
| [style-mod](https://code.haverbeke.berlin/marijn/style-mod) | 4.1.4 | MIT |
| [stylis](https://github.com/thysultan/stylis.js) | 4.2.0 | MIT |
| [supports-preserve-symlinks-flag](https://github.com/inspect-js/node-supports-preserve-symlinks-flag#readme) | 1.0.0 | MIT |
| [thread-stream](https://github.com/mcollina/thread-stream#readme) | 4.2.0 | MIT |
| [toad-cache](https://github.com/kibertoad/toad-cache) | 3.7.4 | MIT |
| [tslib](https://www.typescriptlang.org/) | 2.8.1 | 0BSD |
| [undici](https://undici.nodejs.org) | 8.11.2 | MIT |
| [uqr](https://github.com/unjs/uqr#readme) | 0.1.2, 0.1.3 | MIT |
| [w3c-keyname](https://github.com/marijnh/w3c-keyname#readme) | 2.2.8 | MIT |
| [ws](https://github.com/websockets/ws) | 8.18.3 | MIT |
| [yaml](https://eemeli.org/yaml/v1/) | 1.10.3 | ISC |
| [zod](https://zod.dev) | 4.6.5 | MIT |
