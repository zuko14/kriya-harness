# whisper.cpp b5907 for the 2026.11.4 Media Runtime (win32-x64)

Provenance for the `whisper-cpp` artifact in `manifest.2026.11.4.unsigned.json`, gathered on Windows on 2026-12-09, to check on the Mac before signing.

| | |
|---|---|
| Upstream | https://github.com/ggml-org/whisper.cpp |
| Release tag | `b5907` (published 2026-11-20T15:48:53Z) |
| Tag commit | `5eaee0cc9024eb9e9a99469199920c8b7f5cb9ec` |
| Asset | https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip |
| Asset bytes | 9168428 |
| Asset sha256 | `ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b` |
| Licence | MIT, "Copyright (c) 2023-2026 The ggml authors" |
| LICENSE text | https://raw.githubusercontent.com/ggml-org/whisper.cpp/5eaee0cc9024eb9e9a99469199920c8b7f5cb9ec/LICENSE (sha256 `94f29bbed6a22c35b992c5c6ebf0e7c92f13b836b90f36f461c9cf2f0f1d010d`) |

The zip has no LICENSE file of its own, so the notice must take the text from the tag commit above. `ggml/` and `examples/talk-llama/` carry no separate LICENSE at that commit. `SDL2.dll` is SDL2 (Zlib licence) and is loaded only by the stream/command demos, never by `whisper-cli.exe`; the manifest records the artifact as `MIT AND Zlib`.

Kriya runs `Release/whisper-cli.exe`, which loads `whisper.dll`, `ggml.dll`, `ggml-base.dll` and one `ggml-cpu-*.dll`. Those import MSVCP140, VCRUNTIME140, VCRUNTIME140_1 and (ggml-base, CPU backends) VCOMP140 from the PC's installed Microsoft Visual C++ runtime; the zip ships none of them.

## Every file in the zip

| File | Bytes | sha256 |
|---|---:|---|
| `Release/SDL2.dll` | 2500096 | `de23db1694a3c7a4a735e7ecd3d214b2023cc2267922c6c35d30c7fc7370d677` |
| `Release/bench.exe` | 28160 | `3284053068cc4dd262451a3e26629417dc62881dd9fbfb09773404a24c016ece` |
| `Release/command.exe` | 28160 | `3284053068cc4dd262451a3e26629417dc62881dd9fbfb09773404a24c016ece` |
| `Release/ggml-base.dll` | 730112 | `8d39c07aa87336605b9f635a620dca54717a05ee469a0a8360a98548c13f79f0` |
| `Release/ggml-cpu-alderlake.dll` | 1020928 | `ad8f82b0844638d32ae3430164253c2959c6ced3df91dfe537bf4a4659a78192` |
| `Release/ggml-cpu-cannonlake.dll` | 1064448 | `ee77279108cabd969f343d59e1b276cd4865e253fd9a95ff2964a3ffc8deb1e1` |
| `Release/ggml-cpu-cascadelake.dll` | 1069056 | `5fc36128c3fd4bdd9695a15a6fb107f0ddae8dfdfff5ebeb2c164cb86fab6c44` |
| `Release/ggml-cpu-haswell.dll` | 1021952 | `4f73242546d21ac9d969d7f0b65b59425b6735f200a282217e4bcdb1241b7412` |
| `Release/ggml-cpu-icelake.dll` | 1069056 | `0c81fb0c1eb667d16704db6769746452204765948e0acccf5a4ac0c24d48de87` |
| `Release/ggml-cpu-sandybridge.dll` | 1051136 | `7359322839c10611644a5f4905ae2bf94727f0d75199f7952c0156bbc07428a4` |
| `Release/ggml-cpu-skylakex.dll` | 1064448 | `1677c24c9dfc47e78af1a23151c39d7275198bc6195c6d3c6b303ab845527d48` |
| `Release/ggml-cpu-sse42.dll` | 854016 | `12750ca1f363f89aac65897eec07e263f529fd4935d0ee12922663c7904b95e2` |
| `Release/ggml-cpu-x64.dll` | 859136 | `c693e520294a5c4c664676d32a5adbd4dd4afc737abd7f722299833d46807ad1` |
| `Release/ggml.dll` | 62464 | `854b3c776bf7b5dfe12dc64206a81fece241582d49adff87346b934e1f006361` |
| `Release/llama.dll` | 3212288 | `17b4ba358feaf56560c89842ad8466af79bd34101e2e5e66d0dac069f4b648c2` |
| `Release/main.exe` | 28160 | `3fa5ff8c822a68a5be60fdd6ae9870a9f4f6c49031710d09ee475db14484e29b` |
| `Release/parakeet-cli.exe` | 392192 | `a03ee67848417c9ccd216a07cb475b0d7e01a1ca79759ecb45208ae595993194` |
| `Release/parakeet-quantize.exe` | 106496 | `1ca08a65fc2ffc040db3f7ffbce4f2d2d37122b2511f4f6783d7fe4902bcdf98` |
| `Release/parakeet.dll` | 579072 | `b6eee996231ea539416e252b84504930231d3dcf7a86df5d89e1ed25b3fd4dfa` |
| `Release/stream.exe` | 28160 | `c5ff10a495b45b0ebf1a96a07a67d8e30b24044a77de007bfecae7b705b59488` |
| `Release/test-common-utf8.exe` | 345600 | `76aacddbe8b5c9ee205aa2f29204b54c023b6af91ac581e8164bb20f370fdfdf` |
| `Release/test-parakeet-full-diffusion.exe` | 390144 | `919f57512a3ee9038d1779c019d6fb0830a5132c810ce7249afba810b5d9060d` |
| `Release/test-parakeet-full-gb1.exe` | 386560 | `29bea0126b6fd9c5db6ad1bb103ecbee8e4f1195579cc68b254e2913e527e399` |
| `Release/test-parakeet-full-jfk.exe` | 386560 | `0c858a6b03782d1caa03abe6f6d9e75ee08fb6b4b8f4ee341bcfdac5a715d64d` |
| `Release/test-parakeet.exe` | 375296 | `cef5e2623c94d83698217f72d4ecd44d02e659b1797e1fdb17c6d1b6b0632772` |
| `Release/test-vad-full.exe` | 377856 | `5b68ae8b8bdb7d61a842516baf429442984df9403b56975a0c0f6afcfcd5a8e4` |
| `Release/test-vad.exe` | 374784 | `aa07d93b1d0ff3542e42b532ef67368b6071856fce6e0d22e1165dc40048f776` |
| `Release/test-whisper-buffer-loader.exe` | 11776 | `c9b07e3f8980e45164284adafbe944e37cf97f3f4c489d08bba7128b3d083df7` |
| `Release/test-whisper-lang-detect-abort.exe` | 13312 | `6bcb354e7bed1910f3a3e0090ca5fc8ff01a92c57f4a82e5a450a5b9823e3eec` |
| `Release/test-whisper-zero-samples.exe` | 11776 | `cf2ea123c3c54498b549a35e4fecb1f725e26f878942c7101c7cee8f73a8cc99` |
| `Release/wchess.exe` | 176128 | `c8a884c2f432a3273dc02c4227496c09fef1f2a18e96c4b035dc8387caa80621` |
| `Release/whisper-bench.exe` | 20480 | `79aca284013001cdd4470cb6bbbadd7df463d83816d42c93e7c58a5f5dbb5c5b` |
| `Release/whisper-cli.exe` | 500736 | `5d6dfed3346283b7deda6059540903c9fcffb438bdb9691dbbef8703215e74ab` |
| `Release/whisper-command.exe` | 180736 | `25e4d80da0d1043bb42e9c550462014aa6dc64067fc72ac443e6d37b073726ee` |
| `Release/whisper-lsp.exe` | 181248 | `520dda4f7d78f55251af664925bcaadab8fb84c6687b2b7d539fffd8b9e4ae33` |
| `Release/whisper-quantize.exe` | 113664 | `415031bed695788f8b7c321753e42f5db280ca45946dd7aa37e09dfd51b418ef` |
| `Release/whisper-server.exe` | 747520 | `214418f6705775f8a10fa21f9e4c76f1cd64b3446253cb4d6d9ce0d7c54e9292` |
| `Release/whisper-stream.exe` | 399360 | `4c870005844c79f6aead4cf99190e3352580efb231f816550fdfbfd30d5b6ca4` |
| `Release/whisper-talk-llama.exe` | 482304 | `3ab23ad3d9a641879b2b1a1be2f78c1be3cec10a261fccd0a8c92e671b751d3a` |
| `Release/whisper-vad-speech-segments.exe` | 382464 | `8e7462518e4c4386ab593c13ea798ad8cbafe89b0198efc48219c33240592253` |
| `Release/whisper.dll` | 1315840 | `9b97c86cc0980bf630c673916b2ab7a3f8f591bc8ed59361210d21d111b61e79` |
