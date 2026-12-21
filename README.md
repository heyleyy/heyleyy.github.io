# heyleyy.github.io

Personal academic website of Hayley Seungjoo Lee: https://heyleyy.github.io

Plain static files, no build step. Edit and push; GitHub Pages serves them as they are.

| File | What it holds |
|---|---|
| `index.html` | All page content (about, research, publications, CV, contact) |
| `css/style.css` | Colors, fonts and layout. Light and dark themes are the variables at the top |
| `js/main.js` | Highlights the current section in the navigation |
| `images/profile.jpg` | Profile photo (512×512, location metadata removed) |

**Add a publication:** copy one `<details class="pub">` block in `index.html`. Add links (paper, code) inside it as `<div class="pub-links"><a href="...">paper</a></div>`.

**Preview locally:** open `index.html` in a browser.

`mission100/` is a separate app served at https://heyleyy.github.io/mission100/ and its source is in `mission100-agent/`.
