<p>
  <a href="https://kiarashfa.github.io/DrXDesk/">
    <img src="src/ui/public/og-image.jpg" alt="Dr. X Desk: The desk behind Dr. X Rates." width="100%">
  </a>
</p>

<div align="center">

[![Live demo](https://img.shields.io/badge/Live_demo-kiarashfa.github.io%2FDrXDesk-c9a45c?style=for-the-badge)](https://kiarashfa.github.io/DrXDesk/) [![Donate with PayPal](https://img.shields.io/badge/Donate_on_PayPal-00457C?style=for-the-badge&logo=paypal&logoColor=white)](https://www.paypal.com/donate/?hosted_button_id=S3BD5XFBMMWSJ) [![Buy Me a Coffee](https://img.shields.io/badge/Buy_Me_a_Coffee-FFDD00?style=for-the-badge&logo=buymeacoffee&logoColor=black)](https://www.buymeacoffee.com/kiarashfa)

![Website status](https://img.shields.io/website?url=https%3A%2F%2Fkiarashfa.github.io%2FDrXDesk%2F&label=website&style=flat) ![Deployment](https://img.shields.io/github/deployments/kiarashfa/DrXDesk/github-pages?style=flat) ![Last commit](https://img.shields.io/github/last-commit/kiarashfa/DrXDesk?style=flat) ![Commit activity](https://img.shields.io/github/commit-activity/y/kiarashfa/DrXDesk?style=flat) ![Created](https://img.shields.io/github/created-at/kiarashfa/DrXDesk?style=flat) ![Stars](https://img.shields.io/github/stars/kiarashfa/DrXDesk?style=flat)

</div>

**Dr. X Desk** is the workspace behind [Dr. X Rates](https://kiarashfa.github.io/DrXRates/), where Dr. X rates each film and adds its still frames before they go out to the site.

A new rating starts from a TMDB search and ten scores typed in a row, with the post text written alongside and the director's other films for comparison. Frames are dropped onto a sheet, arranged in groups of up to four with scene titles, and checked for near duplicates. A release then puts everything online in order: the frames go to the [frame gallery](https://github.com/kiarashfa/DrXMedia) first, and the site follows once they load. The [online demo](https://kiarashfa.github.io/DrXDesk/) shows the whole flow in the browser on a snapshot of the site, without publishing anything.

Under the hood, it is a small Node server with a Svelte interface that runs on Dr. X's own computer, reachable only from that computer and signed in with a one-time link. It works on local copies of the two site repositories through checked steps: the ratings file through the site's own format module, frames encoded as AVIF with append-only numbering, and git writes only from its launcher and only on the files a release names. The demo build replaces the server with a stand-in that runs in the browser.

## License and credits

The code is released under the [KFA Source-Available License 1.0](LICENSE). It is **source-available, not open source**: you can read it, fork it and run it privately, but deploying it, modifying it and commercial use need written permission.

Third-party software, data and media are credited in [THIRD_PARTY.md](THIRD_PARTY.md).

---

© 2026 Kiarash Farajzadehahary.

Made with ❤️ for cinephiles.
