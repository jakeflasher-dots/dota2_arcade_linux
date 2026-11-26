# Third-Party Notices & Source Provenance (`arcade_linux`)

`src/arcade_linux/` absorbs and adapts pure-Python standard-library and Lua components from the open-source projects documented below.

---

## 1. Aghs Launcher (`ahb_bridge.py`, `lua/entry.lua`, `lua/http_bridge.lua`, and VPK patch-builder routines in `vpk_reader.py`)

### License (MIT)

```text
MIT License

Copyright (c) 2026 Aghs Launcher contributors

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

### Source Provenance (preserved verbatim from upstream `PROVENANCE.md`)

This release contains a newly written Lua HTTP adapter and startup module, a
Python HTTP bridge, a VPK reader/builder, tests, and documentation.

The project began by examining the behavior and generated addon of VG 0.2.38.
The earlier private prototype included two Lua files extracted from that
installation and a wrapper adapted from it. Those extracted files and that
wrapper are **not included in this public source package**.

The public adapter is newly implemented around metatable-based request objects,
an AHB/1 length-framed protocol, paged response envelopes, and explicit mailbox
acknowledgments. It does not implement VG's wire format and does not load a VG
application, library, or service. The Python components were developed for this
project and updated for this release.

Earlier source code was inspected during the investigation. This is therefore
not represented as a formal clean-room implementation or a legal certification.
Renaming files, writing new source, or selecting a license does not by itself
establish legal clearance in every jurisdiction.

No Workshop VPK, extracted map script, Dota binary, backend response, account
identifier, console log, or captured request is distributed here. Preparation
reads the user's own local Workshop VPK and keeps its original entry point in
the generated local addon so game behavior is preserved. Generated game assets
remain subject to their owners' terms and are outside this package's MIT license.

References used for interfaces and formats:

- [Valve Developer Community: VPK file format](https://developer.valvesoftware.com/wiki/VPK_(file_format))
- [Valve Developer Community: Dota 2 Workshop scripting](https://developer.valvesoftware.com/wiki/Dota_2_Workshop_Tools/Scripting)
- [Python standard library documentation](https://docs.python.org/3/library/)
- [MIT license identifier and text](https://spdx.org/licenses/MIT.html)

---

## 2. Dota 2 Workshop Tools for Linux (`leamare/dota2-tools-linux`)

Portions of `steam_locator.py` (Steam `appinfo.vdf` binary KV1 reader & VDF manifest discovery), `workshop.py` (hybrid Windows depots `373302`/`373303`/`381450` + native Dota 2 symlink/copy layout and `DepotDownloader` integration), and `vconsole.py` (Source 2 VConsole TCP binary wire client and terminal launcher) are adapted from [`leamare/dota2-tools-linux`](https://github.com/leamare/dota2-tools-linux).

```text
MIT License

Copyright (c) Dota 2 Workshop Tools for Linux contributors (leamare)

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
