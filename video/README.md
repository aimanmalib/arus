# Demo film

121 seconds, 1920×1080, narration in an AI clone of Aiman's own voice (ElevenLabs), English captions. Served from the
demo site at [arus.sasateguh.com/video/arus.mp4](https://arus.sasateguh.com/video/arus.mp4); the MP4 is not in git.

Version 3, 2 December 2026 (UTC), rendered 17:48 UTC. dari_komit: `e9e809d`. Every page shown is the live site
running that build, on contract v3 (`0x9bf6bc44571a701032e4e1e487510fc63b618a18`), captured 17:35–17:37 UTC.
sha256 of the MP4: `c67ef033ed702e09cd8a47b6c18ddc33b323de716adaa47166f383a79912b8a7`. After the film the page gained two
small texts: the replay day's caption now says it is in Kuala Lumpur time (UTC+8), and the drill says when it is waiting
for a run to finish. Nothing the film shows changed otherwise.

- [`skrip.json`](skrip.json): the fourteen narration lines, as captioned (`sari`) and as spoken (`baca`).
- [`tangkap-v3.mjs`](tangkap-v3.mjs): the captures. It presses one button, the classical-key drill, whose five attempts
  the chain and the contract refuse (17:37 UTC, sequencer balance unchanged). The rest is read only: the hero (cut above
  the film link), the batch cards of an honest hour and the three lies already on chain (batches 0 to 3 of contract v3,
  sent from the live page between 17:00 and 17:11 UTC), House 2's opened envelope next to the published data, and the
  native rollup `arus-1`. Its log is `assets/shots/log-v3.json`.
- [`tangkap.mjs`](tangkap.mjs) and [`tangkap-semula.mjs`](tangkap-semula.mjs): the version 2 captures (contract v2,
  batches 2 to 5, 14:26 to 14:31 UTC), kept as history.
- [`verify-v3.txt`](verify-v3.txt): the `pnpm verify` run (17:38 UTC, every check passed) that the terminal scene
  quotes; long hashes are shortened with "…".
- [`index.tmpl`](index.tmpl) + [`filem.json`](filem.json): the film, one page where every frame is a function of time,
  rendered with the host's video tool (HyperFrames), which then normalises loudness and measures the file.
- [`transkrip.txt`](transkrip.txt): speech-to-text of the final film, checked against `skrip.json`.

## Scenes

| From (s) | Line | Screen |
|---|---|---|
| 0.0 | `buka` | a day of 15-minute readings (title card) |
| 6.0 | `apa` | the page's hero and the replay day |
| 14.8 | `meter` | sign, seal, settle (diagram) |
| 26.6 | `batch` | `submitBatch` and the precompiles, contract v3 |
| 35.8 | `jalan` | batch 0 attested by the watchtower |
| 44.1 | `resit` | batch 0 settled: receipt, withdrawals, carried by `arus-1` |
| 51.5 | `tipu1` | batch 1, +2,500 Wh: `proveBadTotal` |
| 60.8 | `tipu2` | batch 2, a tripled reading: `proveBadSignature` |
| 69.4 | `tipu3` | batch 3, readings nobody can show: unanswered challenge |
| 77.2 | `klasik` | the classical-key drill: five attempts refused |
| 85.4 | `sulit` | the published data next to House 2's opened envelope |
| 91.9 | `asli` | the native rollup `arus-1`: batch 1, the two rejected lying batches, batch 0 finalized |
| 105.5 | `sahkan` | `pnpm verify`, both layers |
| 114.5 | `tutup` | end card |

Version 2 (98 s, 14:51 UTC, contract v2) had no `klasik` or `asli` scene and said "a watchtower can prove any lie"
and "Only the household opens its own readings"; version 3 corrects both lines and shows the page as it is on
contract v3.
