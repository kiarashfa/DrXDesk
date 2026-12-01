# Third-party material

Dr. X Desk includes or relies on the third-party material listed here. Each item stays under its own license, and the KFA Source-Available License does not apply to it.

## Required notices

- This product uses the TMDB API but is not endorsed or certified by TMDB.

The sentence appears at the foot of every screen of the desk and of its online demo.

## Software

| Name | Used for | License |
| --- | --- | --- |
| [Svelte](https://svelte.dev) | The interface (built into the page, with its small helpers clsx and esm-env) | MIT |
| [sharp](https://sharp.pixelplumbing.com) | Encoding frames as AVIF, previews and the near-duplicate check | Apache-2.0 |
| [libvips](https://github.com/libvips/libvips) | The image library inside sharp (prebuilt binaries installed with it) | LGPL-3.0-or-later |
| [dotenv](https://github.com/motdotla/dotenv) | Reading the API keys from the ratings repository's .env file | BSD-2-Clause |

These are installed from npm (package.json) and are not stored in this repository. Build and test tools are not listed.

## Fonts

| Font | License | Source |
| --- | --- | --- |
| EB Garamond (variable) | SIL Open Font License 1.1 | Copyright 2017 The EB Garamond Project Authors (https://github.com/octaviopardo/EBGaramond12). Self-hosted through [@fontsource-variable/eb-garamond](https://fontsource.org/fonts/eb-garamond) |
| Inter (variable) | SIL Open Font License 1.1 | Copyright 2016 The Inter Project Authors (https://github.com/rsms/inter). Self-hosted through [@fontsource-variable/inter](https://fontsource.org/fonts/inter) |
| JetBrains Mono (variable) | SIL Open Font License 1.1 | Copyright 2020 The JetBrains Mono Project Authors (https://github.com/JetBrains/JetBrainsMono). Self-hosted through [@fontsource-variable/jetbrains-mono](https://fontsource.org/fonts/jetbrains-mono) |

Copies of EB Garamond and Inter (`scripts/brand/fonts/`, with their licenses in `FONT-LICENSES.txt`) are used only to draw the social preview image and are not served by the desk.

## Data and services

| Name | Used for | Terms |
| --- | --- | --- |
| [TMDB](https://www.themoviedb.org/) | Film search, film details and posters; posters are loaded from TMDB's image servers | [TMDB API terms of use](https://www.themoviedb.org/api-terms-of-use) |
| [OMDb API](https://www.omdbapi.com/) | IMDb, Rotten Tomatoes and Metacritic scores, fetched by the Dr. X Rates tools the desk runs, and a key check on request | [omdbapi.com](https://www.omdbapi.com/) |
| [GitHub](https://github.com/) | Pushing to the two repositories, the status of the site's deploy (GitHub API) and checking that new frames are online (GitHub Pages) | [GitHub Terms of Service](https://docs.github.com/en/site-policy/github-terms/github-terms-of-service) |

The online demo bundles a snapshot (`src/ui/demo/snapshot.json`) of film details that Dr. X Rates takes from TMDB and OMDb (titles, years, runtimes, genres, directors, top cast, poster paths and scores), next to Dr. X's own ratings.

## Media

**Posters, from TMDB.** The desk and its demo store only TMDB image paths and load the posters from TMDB's image servers. They belong to their respective rights holders and are provided through the TMDB API.

**Film still frames.** The frames the desk encodes and publishes, and the published frames the demo shows from the Dr. X Media site (`kiarashfa.github.io/DrXMedia/`), belong to their respective rights holders and are not covered by the KFA license; the Appendix of the LICENSE file says so.

## License texts

<details>
<summary>SIL Open Font License 1.1</summary>

```
Copyright 2017 The EB Garamond Project Authors (https://github.com/octaviopardo/EBGaramond12)
Copyright 2016 The Inter Project Authors (https://github.com/rsms/inter)
Copyright 2020 The JetBrains Mono Project Authors (https://github.com/JetBrains/JetBrainsMono)

This Font Software is licensed under the SIL Open Font License, Version 1.1.
This license is copied below, and is also available with a FAQ at:
http://scripts.sil.org/OFL


-----------------------------------------------------------
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
-----------------------------------------------------------

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded,
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
OTHER DEALINGS IN THE FONT SOFTWARE.
```

</details>

<details>
<summary>MIT License</summary>

```
MIT License

Svelte: Copyright (c) 2016-2026 Svelte Contributors
clsx: Copyright (c) Luke Edwards <luke.edwards05@gmail.com> (lukeed.com)
esm-env: Copyright 2022 Benjamin McCann

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

</details>
