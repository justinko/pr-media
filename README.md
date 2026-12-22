# PR media

Capture screenshots and short interaction clips from a local web app for a pull request. The CLI reads a JSON shot list and prints captioned Markdown for the files it saves.

## Install

From the consuming Git checkout, use Node.js 24 or newer and add the tagged package as a development dependency.

```sh
npm install --save-dev github:justinko/pr-media#v0.2.0
npm pkg set scripts.pr-media=pr-media
npx playwright install chromium
```

Commit the npm manifest and lockfile. In a fresh checkout, use `npm ci` and install Chromium. On Linux, use `npx playwright install --with-deps chromium` to include system dependencies. The command `npm run pr-media -- --help` verifies the executable is installed.

## Write a shot list

Start the app, then put its actual local URL in `baseUrl`. Save the JSON in an ignored directory such as `tmp/pr_media/`. This example assumes a synthetic project with a details button.

```json
{
  "baseUrl": "http://localhost:3000",
  "shots": [
    {
      "name": "projects",
      "caption": "The demo project appears in the list.",
      "steps": [
        { "goto": "/projects" },
        { "highlight": "text=Details", "label": "Project details" }
      ]
    }
  ],
  "clips": [
    {
      "name": "project-details",
      "caption": "Opening the project shows its details.",
      "viewport": "mobile",
      "steps": [
        { "goto": "/projects" },
        { "highlight": "text=Details", "label": "Open details" },
        { "click": "text=Details" },
        { "waitFor": "h1:has-text('Project details')" }
      ]
    }
  ]
}
```

Use an HTTP or HTTPS URL on `localhost`, `127.0.0.1`, or a `.localhost` subdomain. The CLI checks that page navigation stays on that origin. A page can still make external requests. Use your app's synthetic data and local sign-in instructions.

- Supply optional `cookies` as an array of `{"name": "...", "value": "..."}` objects. The CLI applies them to the base URL before running an optional `signIn` array of steps. Each shot and clip starts with the resulting cookies. Local storage is shared within the run. Keep session cookies and shot lists containing credentials out of Git.
- Give each shot and clip a unique `name` made of lowercase letters, digits, and dashes. Each entry needs at least one step. Its `caption` is optional.
- Set `viewport` on the list or override it on a shot or clip. Choose `desktop` (1600 × 1000, default), `laptop` (1280 × 800), `tablet` (768 × 1024), `mobile` (390 × 844), or `{"width": 1024, "height": 768}`. These sizes check responsive layout in Chromium without emulating device hardware.
- Use `fullPage: true` for a full-page PNG or `element` for a selector crop. An element crop takes precedence.
- Clips record WebM. Start with a `goto` followed by an interaction to open on a loaded frame. A moving pointer and red marker show interactions. Input actions take extra time while the marker animates. The default `pauseMs` is 1500, with an extra pause on the final step.
- Each step takes one action. Use `goto` for a path or same-origin URL. Use a Playwright selector for `click`, `scrollTo`, `highlight`, `fill`, or `select`. With `fill` and `select`, supply `text` for the input or option. Use `wait` for milliseconds or `waitForLoad: true` for loading and Turbo navigation. Clicks wait for active Turbo visits, frames, and forms to finish.

### Annotations and timing

Add `{"highlight": "#save", "label": "Save changes"}` immediately before a click or after the result becomes visible. A red arrow points at the target. The optional label must be a nonempty single line. The CLI numbers labeled arrows when more than one is shown and prints the key under the caption. A clip counts all highlights in sequence. A still counts only the visible highlights remaining after the last `goto`, `click` or `press`. Element crops expand to include their arrows. A visible target outside the selected element fails the shot.

- Use `{"waitFor": "#result"}` for a visible target or `{"waitForHidden": ".spinner"}` for a hidden or removed target. Prefer these to a fixed delay.
- Use `{"hover": "#menu"}` to reveal a menu or `{"press": "Enter"}` to send a key to the focused page control. Key combinations such as `Control+Enter` also work.
- A still hides the caret and disables animations. Clips retain motion. The CLI checks for failed page loads and waits up to ten seconds for visible images and fonts. Check the local app if a capture times out.

## Capture and attach

```sh
npm run pr-media -- --validate tmp/pr_media/demo.json
npm run pr-media -- tmp/pr_media/demo.json
```

Validation checks JSON and shot-list structure without opening a browser. Capture verifies selectors and page state. The CLI writes PNGs and WebMs under the calling checkout's `tmp/pr_media/<branch-slug>/`. Reusing a name overwrites that file. A failed step reports its entry and step number and removes a partial recording.

Open each PNG and play each WebM to verify that it shows the intended state and synthetic data. After a successful capture the CLI prints captions, Markdown image references and an example `gh pr edit` command. Put the Markdown under `## Screenshots` in the PR body. When authorized to update the PR, run the command with the actual PR number and body file. Use a GitHub CLI version with `--attach` support and check the resulting PR body for uploaded attachment URLs. If a partial upload fails, preserve successful URLs and retry only the missing attachments.

## Test the CLI

Run `npm ci`, install Chromium, then run `npm test`. The browser tests exercise delayed Turbo visits and frame navigation, cookie and form sign-in, screenshots, crops, labels, viewport sizes, keyboard actions, interaction markers, and the final frame of a recording.
