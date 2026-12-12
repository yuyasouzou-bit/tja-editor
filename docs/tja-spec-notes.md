# tja の解釈について（資料と、確かめられなかった点）

このツールは tja の仕様を推測で書かず、**OpenTaiko 0.7.0.21 のソース（MIT License）** を読んで、その処理を移植しています。
太鼓さん次郎はソースが公開されていないため、OpenTaiko に入っている「次郎互換（COMPAT: jiro1）」の作りを基準にしています。

## 参照したソース

| 内容 | OpenTaiko のファイル | このツールのファイル |
| --- | --- | --- |
| 行の分類（コメント・命令・ヘッダー・ノーツ） | `src/Songs/CTja.cs`（tInput_V4 など） | `src/core/lexer.ts`, `src/core/parser.ts` |
| 小節・ノーツの時刻、BPM・MEASURE・DELAY・分岐 | `src/Songs/CTja.cs`（GotoNextDiv, ParseCommand, 分岐処理） | `src/core/timing.ts` |
| 数値・複素数の読み方（#SCROLL 1+2i など） | `src/Songs/CTja.cs`（ParseComplex） | `src/core/numbers.ts` |
| ノーツの画面上の位置 | `NotesManager.GetNoteXY`, `CTja.UpdateScrolledChipPosition`, `ApplyNoteXYDirection` | `src/preview/position.ts` |
| ノーツの種類 | `NotesManager.cs` | `src/core/notes.ts` |

## 時刻の決まり（すべての画面で同じ計算を使う）

- 時刻は「最初の小節の頭 = 0ms」。曲の再生位置 = 譜面の時刻 − OFFSET×1000。
- OFFSET は OpenTaiko と同じく、ミリ秒に切り捨て（0に向かって）て使う。
- 1文字の長さ = 15000 / BPM × (拍子の分子 / 分母) × 16 / その小節の文字数（ms）。
- 小節の文字数は、空白と記号を除いた英数字の数（`,` の行の `,` より後ろの文字も数に入る、という OpenTaiko の動きもそのまま再現し、警告を出す）。
- `#DELAY`：OpenTaiko/TJAPlayer3 互換では、止まっている間も HBSCROLL のノーツが流れ続ける。次郎互換では止まる。

## 互換モード

画面上の「互換」で切り替えます。「譜面に従う」は、譜面の `COMPAT:` ヘッダーに従い、なければ OpenTaiko 既定になります。

| 選択肢 | 中身 |
| --- | --- |
| OpenTaiko（既定） | OpenTaiko の `COMPAT: oos` |
| TJAPlayer3 | OpenTaiko の `COMPAT: tjap3` |
| 太鼓さん次郎（近似） | OpenTaiko の `COMPAT: jiro1`（jiro2・tmg も同じ扱い） |

## 対応している命令

`#START` `#END` `#BPMCHANGE` `#MEASURE` `#SCROLL`（複素数も） `#HISPEED` `#DELAY` `#GOGOSTART` `#GOGOEND`
`#BARLINEOFF` `#BARLINEON` `#HBSCROLL` `#BMSCROLL` `#NMSCROLL` `#LYRIC` `#DIRECTION` `#SUDDEN` `#JPOSSCROLL`
`#BRANCHSTART` `#N` `#E` `#M` `#BRANCHEND` `#SECTION` `#LEVELHOLD`

これ以外の命令（OpenTaiko 独自の演出用の命令など）は、**消さずにそのまま残し、時刻には影響しないもの**として扱います。
仕様を確認してから、必要なものに対応していきます。

## 確かめられなかった点・近似にしている点

1. **太鼓さん次郎の本当の動き**：ソースが非公開のため確かめられません。OpenTaiko の次郎互換の作りに合わせています。
2. **次郎互換の拍のずれの蓄積**（OpenTaiko の `th16BeatDrift`）：まだ入れていません。次郎互換で HBSCROLL と BPM 変化を細かく組み合わせたとき、ごくわずかに位置がずれることがあります。
3. **次郎互換で、判定枠を過ぎたノーツが通常スクロールになる動き**：まだ入れていません（「過ぎたノーツも表示する」をオンにしたときだけ見え方が変わります）。
4. **#SUDDEN の「動き出す前の位置」**：おおよその位置で表示しています。
5. **オート演奏の連打の音**：1秒に15回で鳴らしています（ゲームの演出とは違います）。風船は打数ぶんを等間隔で鳴らします。
6. **ドン・カッの音**：著作権のある音源は使わず、合成した音です。
7. **再生速度を変えると音の高さも変わります**（音の高さを保つ処理は今後検討）。

## レーンエディタでの決めごと（1-B）

1. **#MEASURE は小節の頭にだけ入れます**。小節の途中の #MEASURE が各シミュレーターでどう扱われるか確かめていないためです（テキスト欄では自由に書けます）。
2. **連打・風船の中に連打を重ねて置くと、古いほうを消します**。連打の中にドンなどを置くことはできます（そのまま残します）。
3. **新しい風船の打数は5**にしています（OpenTaiko で BALLOON が足りないときの値と同じ）。
4. **分岐のある譜面**では、表示中の分岐（普通・玄人・達人）だけを編集します。分岐ごとの BALLOONNOR／EXP／MAS があればそちらを書き換え、なければ BALLOON を書き換えます。3つの分岐をまとめて扱う画面は第2段階で作ります。
5. **カンマの後ろに文字がある小節**（`1111,2222` のような1行に2小節の書き方など）は、書き方を壊さないようにレーンからは書き換えず、テキスト欄で直すよう案内します。

気になる譜面で OpenTaiko と見え方が違うときは、その譜面（の一部）と、どこが違うかを教えてください。
