# PR media

Capture screenshots and short interaction clips from a local web app for a pull request. The CLI reads a JSON shot list and prints captioned Markdown for the files it saves.

## Install

From the consuming Git checkout, use Node.js 24 or newer and add the tagged package as a development dependency.

```sh
npm install --save-dev github:justinko/pr-media#v0.1.0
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
      "steps": [{ "goto": "/projects" }]
    }
  ],
  "clips": [
    {
      "name": "project-details",
      "caption": "Opening the project shows its details.",
      "steps": [{ "goto": "/projects" }, { "click": "text=Details" }]
    }
  ]
}
```

Use an HTTP or HTTPS URL on `localhost`, `127.0.0.1`, or a `.localhost` subdomain. The CLI checks that page navigation stays on that origin. A page can still make external requests. Use your app's synthetic data and local sign-in instructions.

- Supply optional `cookies` as an array of `{"name": "...", "value": "..."}` objects. The CLI applies them to the base URL before running an optional `signIn` array of steps. Each shot and clip starts with the resulting cookies. Local storage is shared within the run. Keep session cookies and shot lists containing credentials out of Git.
- Give each shot and clip a unique `name` made of lowercase letters, digits, and dashes. Each entry needs at least one step. Its `caption` is optional.
- Shots use a 1600 × 1000 viewport. Use `fullPage: true` for a full-page PNG or `element` for a selector crop. An element crop takes precedence.
- Clips record WebM. Leading navigation finishes before recording begins, and the last step is always recorded. The default `pauseMs` is 1500, with an extra pause on the final step.
- Each step takes one action. Use `goto` for a path or same-origin URL. Use a Playwright selector for `click`, `scrollTo`, `highlight`, `fill`, or `select`. With `fill` and `select`, supply `text` for the input or option. Use `wait` for milliseconds or `waitForLoad: true` for loading and Turbo navigation. Clicks wait for active Turbo visits, frames, and forms to finish.

## Capture and attach

```sh
npm run pr-media -- tmp/pr_media/demo.json
```

The CLI writes PNGs and WebMs under the calling checkout's `tmp/pr_media/<branch-slug>/`. Reusing a name overwrites that file. A failed step reports its entry and step number and removes a partial recording.

Open each PNG and play each WebM to verify that it shows the intended state and synthetic data. After a successful capture the CLI prints captions, Markdown image references and an example `gh pr edit` command. Put the Markdown under `## Screenshots` in the PR body. When authorized to update the PR, run the command with the actual PR number and body file. Use a GitHub CLI version with `--attach` support and check the resulting PR body for uploaded attachment URLs. If a partial upload fails, preserve successful URLs and retry only the missing attachments.

## Test the CLI

Run `npm ci`, install Chromium, then run `npm test`. The browser tests exercise delayed Turbo visits and frame navigation, cookie and form sign-in, screenshots, and the final frame of a recording.
