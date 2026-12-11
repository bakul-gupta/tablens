# TabLens

A Chrome extension that groups tabs by what they're about and finds any text across all open tabs. It runs entirely on-device: no server, no API key, no network requests.

## Install

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and choose the [`src/`](src/) folder.

## Repository layout

```
src/     the extension (manifest, background, content scripts, lib, popup, icons)
tests/   unit and end-to-end tests
docs/    usage guide, original idea, design decisions
```

- [docs/usage.md](docs/usage.md): how to use it, shortcuts, privacy
- [docs/idea.md](docs/idea.md): the original idea and goals
- [docs/decisions.md](docs/decisions.md): design decisions and their reasons
- [docs/phase2.md](docs/phase2.md): Phase 2 design (Unsorted inbox, suggestions, rules) and what's built
- [docs/phase3.md](docs/phase3.md): Phase 3 design (one-box popup, group details) and what's built

## Tests

Run from the repo root:

```sh
npm test                                   # unit tests, no dependencies
npm i -D playwright && npx playwright install chromium
CHROME_PATH=<Chrome for Testing or Chromium> npm run test:e2e
```

## License

[MIT](LICENSE)
