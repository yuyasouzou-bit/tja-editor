# 第三者のソフトウェアについて

## 移植したコード

### OpenTaiko（MIT License）
`src/core/timing.ts` と `src/core/lexer.ts`・`src/core/parser.ts`・`src/core/numbers.ts`・`src/core/notes.ts` の一部は、
OpenTaiko の `OpenTaiko/src/Songs/CTja.cs`、`OpenTaiko/src/Stages/07.Game/Taiko/NotesManager.cs`、
`OpenTaiko/src/Helpers/ObjectExtensions.cs` の処理を TypeScript に移植したものです。

- https://github.com/0auBSQ/OpenTaiko

```
MIT License

Copyright (c) 2021 0auBSQ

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

## 参考にしたもの（コード・画像は使っていません）
- PeepoDrumKit（Copyright (c) 2022 Samyuu）: 画面構成・操作・ショートカットの考え方のみ参考。オープンソースの利用許可が明記されていないため、コードと画像は使用していません。
- PeepoDrumKit-web（hotsixman）: 上の移植版。同じ理由でコードは使用していません。
- TJA Code Pad（Mos305）/ TJAEditor: 機能の考え方のみ参考。

## 使っているライブラリ（npm）
- CodeMirror 6（MIT）, dockview-core（MIT）, encoding-japanese（MIT）, Svelte（MIT）, Vite / Vitest（MIT）

## dockview-core のスタイル（src/vendor/dockview.css）

npm パッケージ dockview-core 8.11.1 の `dist/dockview-core.js` に含まれる CSS を、そのままファイルに取り出して使っています。

```
MIT License

Copyright (c) 2021 mathuo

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
