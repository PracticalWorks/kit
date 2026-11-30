# @practicalworks/inngest-kit

One way to set up [Inngest](https://www.inngest.com/) in a Node app, with the rules that are easy to relearn the hard way built in:

- every app declares **Connect** or **Serve**, and the kit builds its client the same way for both;
- a Connect app is **never PUT-synced**, and a Serve app is synced over https only;
- a cron whose flag is paused **does nothing**, so a resync or a hand-fired run cannot wake it;
- at boot an app publishes **how many functions it declares**, so a check can compare that with what the server registered.

It pins `inngest` 4.21.0 and re-exports `Inngest`, `NonRetriableError` and `connect`, so an app that imports them from here shares the kit's one copy of the SDK.

## Install

```sh
pnpm add @practicalworks/inngest-kit
```

Node 20 or later. ESM only.

## Configuration

The kit reads four environment variables and refuses, with a reason, rather than guess:

| Variable | Meaning |
| --- | --- |
| `INNGEST_BASE_URL` | The Inngest server. Required: with none, the SDK would fall back to `localhost:8288`, where crons register against nothing and never fire. |
| `INNGEST_DEV` | `1` for dev mode, `0` for signed mode. Anything else refuses. |
| `INNGEST_SIGNING_KEY` | Required in signed mode, and for any app built with `requireSigningKey: true`. |
| `INNGEST_EVENT_KEY` | Optional. Used for sending events when set. |

`createInngestApp(spec)` returns `{ spec, config, client }`. When the configuration refuses, `client` is `null` and `config.reason` says why, so an app can boot with Inngest off and say so instead of crashing. Every client is built with `checkpointing: false`, which keeps one step per request: the v4 default falls back to async after five minutes over Connect, and a long step loses every run to it.

## Connect vs Serve

An app is one or the other, and says which in its spec.

**Connect.** The app dials the server over a WebSocket and keeps the connection open. It registers by reconnecting, so there is no sync step at all.

```ts
import { connect, connectOptions, createInngestApp } from "@practicalworks/inngest-kit";

const app = createInngestApp({ id: "my-worker", transport: "connect", requireSigningKey: true });
if (!app.client) throw new Error(app.config.ok ? "no client" : app.config.reason);

const functions = [/* app.client.createFunction(...) */];
const connection = await connect(connectOptions(app, functions, `my-worker-${process.pid}`));
// The app owns shutdown: close the connection first in your own drain.
process.on("SIGTERM", () => void connection.close());
```

`connectOptions` passes `handleShutdownSignals: []`, so the SDK installs no signal handlers of its own. For an `https` base URL it dials `wss://<host>/v0/connect`. A self-hosted server advertises its gateway as `ws://<host>:8289`, which a TLS proxy does not publish, so the proxy is expected to route `/v0/connect` on 443 to it. A plain-http local server keeps the gateway it advertises.

**Serve.** The server calls the app over HTTP, at a route your framework adapter mounts. The app is registered by a `PUT` to that route, usually as a deploy step:

```ts
import { createInngestApp, syncServeApp } from "@practicalworks/inngest-kit";

const app = createInngestApp({ id: "my-api", transport: "serve" });
const result = await syncServeApp(app, "https://api.example.com/api/inngest", functions, readRegistered);
// { declared: 3, registered: 3 }, or a throw naming the gap, so the deploy goes red.
```

`readRegistered(appId)` is yours: it reads how many functions the server now holds for that app, or `null` if it holds none. The kit does not mount the Serve route. Use the framework adapter from `inngest` (for example `inngest/hono` or `inngest/express`) and add `inngest@4.21.0` to your own dependencies so both resolve to the same copy.

## The PUT-sync refusal

`putSync(app, serveUrl)` is the one sync path, and it refuses before any request is made when:

- the app is a **Connect** app. A PUT re-registers it as SERVE, and the server then calls it over HTTP through whatever proxy sits in front of it, where a request cut of about 100 seconds ends long steps. A Connect app re-registers by reconnecting;
- the URL is plain **http** to anything but `localhost` or `127.0.0.1`. The server calls the app back at the URL it registered, so registering over http sends every invocation over http.

`putRefusal(app, serveUrl)` returns the same reason as a string, or `null`, for a tool that wants to check first.

## Pausing a cron: `holdWhenPaused`

Wrap a cron's handler so that a paused flag returns `{ held: name }` before any work runs:

```ts
import { envCronFlags, holdWhenPaused } from "@practicalworks/inngest-kit";

const flags = envCronFlags(() => process.env.CRONS_PAUSED); // "nightly-report,cleanup" or "all"

app.client.createFunction(
  { id: "nightly-report", triggers: [{ cron: "0 3 * * *" }] },
  holdWhenPaused(flags, "nightly-report", async ({ step }) => {
    // ...
  }),
);
```

The flag is read at the start of every run, so a value changed at run time counts. Every run is held, a hand-fired one too: clearing the flag is the way back. `envCronFlags` takes a comma-separated list of cron names, or `all`. For flags kept anywhere else, pass any object with `paused(name): boolean | Promise<boolean>`.

## The declared function count

The server holds one function for each one an app declares, plus one shadow function for each `onFailure` handler. `declaredCount(appId, functions)` counts them the same way. An app sends that count at boot:

```ts
import { publishDeclared } from "@practicalworks/inngest-kit";

await publishDeclared(app, functions, process.env.BUILD_SHA ?? "dev");
```

This sends the event `factory/inngest.declared` (exported as `DECLARED_EVENT`) with data `{ app, declared, build }`. The event name is a contract: a check that compares each app's declared count with the count the server registered reads it, so it does not change between versions. `publishDeclared` never throws, because a boot must not fail on a report: it returns `{ ok: false, reason }` and the check sees the report missing.

A Serve app gets the same comparison at deploy time from `syncServeApp`, which throws when declared and registered differ.

## License

MIT
