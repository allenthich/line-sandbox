# Contributing to line-sandbox

This guide shows you how to build and check line-sandbox locally and how
releases reach users. For repository conventions, see [AGENTS.md](AGENTS.md).

## Develop line-sandbox

You need Node.js 24 and npm, plus Docker to build the image.

```shell
npm ci
npm run fmt && npm run lint && npm run typecheck && npm run lint:effect
npm test
npm run build
docker build -t line-sandbox .
```

## Cut a release

release-please automates releases. As Conventional Commits land on `main`, the
Release workflow keeps a release pull request open with the next version and
changelog. When you merge that pull request, the workflow tags `vX.Y.Z`, creates
the GitHub release, and pushes the Docker image to
`ghcr.io/allenthich/line-sandbox`. While the version is below 1.0, a breaking
change raises the minor version.

The workflow also attaches the `@line-sandbox/liff` package to the release as
`line-sandbox-liff.tgz`, and release-please updates the install command in the
adapter's README.

Don't edit versions by hand. release-please updates
`.release-please-manifest.json`, every `package.json`, and `package-lock.json`.
