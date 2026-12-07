# TabLens

A Chrome extension that groups tabs by what they're about and finds any text across all open tabs. It runs entirely on-device: no server, no API key, no network requests.

## Repository layout

- [`tablens/`](tablens/) — the extension. See [`tablens/README.md`](tablens/README.md) for install and usage.
- [`idea.md`](idea.md) — the original idea and goals.
- [`decisions.md`](decisions.md) — design decisions and their reasons.

## Quick start

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and choose the `tablens/` folder.

## Tests

```sh
cd tablens
npm test            # unit tests
npm install && npm run test:e2e   # end-to-end (Playwright)
```

## License

[MIT](LICENSE)
