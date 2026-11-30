# kit

Shared packages from Practical Works, published to public npm with provenance under `@practicalworks/*`.

| Package | What it is |
| --- | --- |
| [`@practicalworks/inngest-kit`](packages/inngest-kit) | One way to set up Inngest: Connect or Serve, the PUT-sync refusal, the cron pause hold, and the declared function count. |

Install any of them from npm with no token and no `.npmrc`:

```sh
pnpm add @practicalworks/inngest-kit
```

## Working in this repo

A pnpm workspace: each package lives in `packages/<name>`.

```sh
pnpm install
pnpm guard      # this repo is public: fails on credentials, internal refs, hosts and names
pnpm build
pnpm typecheck
pnpm test
```

`pnpm guard:history` runs the same scan over every commit message and patch.

## Releasing

Bump a package's `version` and merge to `main`. `.github/workflows/publish.yml` publishes every package whose version is not on npm yet, through npm trusted publishing (no token), and checks the provenance attestation afterwards. It also publishes the same version to GitHub Packages, for consumers whose `.npmrc` maps the `@practicalworks` scope there.

A new package name must exist on npm before its trusted publisher can be added, so the first version of each name is published by hand.

## License

MIT
