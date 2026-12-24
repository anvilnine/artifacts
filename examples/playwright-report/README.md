# Playwright report example

A made-up shop page with five Playwright tests. One fails on purpose: the page forgets the discount
for five boats. The tests take screenshots, so the report has something to show.

Use it to try publishing a report before you change your own project.

## Make the report

```bash
npm ci
npx playwright install chromium
npm test                       # 1 failed, 4 passed
npx playwright show-report     # Ctrl+C to stop
```

## Publish it

From this folder, with a [Publish key](../../docs/auth.md) and the [CLI](../../docs/cli.md):

```bash
export ARTIFACTS_URL=https://artifacts.example.com
export ARTIFACTS_API_KEY=your-key
artifacts deploy playwright-report --slug boats --visibility private
```

The command prints a private link. If it says that the name is taken, choose another slug.
Open the link in another browser and choose the failed test.

Fix the bug in `shop/shop.js` (`> 5` should be `>= 5`) and run the tests again. Then replace the report:

```bash
artifacts deploy playwright-report --slug boats --replace
```

The same link shows the new report.

## Publish one from every pull request

[`.github/workflows/playwright-report.yml`](.github/workflows/playwright-report.yml) does this in
GitHub Actions. It works in a project that already has Playwright tests and a `package-lock.json`.
[What to set and how it behaves](../../docs/ci-preview.md#pattern-c-playwright-report-per-pull-request).
