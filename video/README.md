# Demo film

98 seconds, 1920×1080, narration in an AI clone of Aiman's own voice (ElevenLabs), English captions. Served from the
demo site at [arus.sasateguh.com/video/arus.mp4](https://arus.sasateguh.com/video/arus.mp4); the MP4 is not in git.

- [`skrip.json`](skrip.json): the twelve narration lines, as captioned (`sari`) and as spoken (`baca`).
- [`tangkap.mjs`](tangkap.mjs): the captures. It opens the live site and presses the real buttons: one honest hour and
  the three lies, each a set of testnet transactions (contract v2, batches 2 to 5, 2 December 2026, 14:26 to 14:31 UTC).
  [`tangkap-semula.mjs`](tangkap-semula.mjs) photographs the same batches again at twice the pixel density.
- [`index.tmpl`](index.tmpl) + [`filem.json`](filem.json): the film, one page where every frame is a function of time,
  rendered with the host's video tool (HyperFrames), which then normalises loudness and measures the file.
