// `@practicalworks/inngest-kit`: one way for an app to set up Inngest, carrying
// the rules each app used to relearn by hand:
//   - each app declares Connect or Serve, and a Connect app is never PUT-synced
//     (a PUT re-registers it as SERVE behind a proxy's ~100 s request cut);
//   - a Serve app registers over https and checks the count it landed;
//   - a cron whose flag is paused does nothing, so a resync cannot wake it;
//   - at boot the app publishes how many functions it declares, so a check can
//     compare that with what the server registered.
import { Inngest } from "inngest";
import type { ConnectHandlerOptions } from "inngest/connect";

// The SDK, re-exported: an app that imports it from here shares the kit's one copy.
export { Inngest, NonRetriableError } from "inngest";
export { connect, type WorkerConnection } from "inngest/connect";

export type Transport = "connect" | "serve";

export interface InngestAppSpec {
  /** The app's id on the Inngest server. */
  id: string;
  transport: Transport;
  /** Refuse to build a client with no INNGEST_SIGNING_KEY in either mode. */
  requireSigningKey?: boolean;
}

export type InngestConfig = { ok: true; baseUrl: string; signed: boolean } | { ok: false; reason: string };

type Env = NodeJS.ProcessEnv | Record<string, string | undefined>;

/**
 * Whether Inngest is configured, and why not. INNGEST_DEV=1 is dev mode, 0 is
 * signed mode, anything else refuses. No base URL refuses too:
 * the SDK would fall back to localhost:8288, where nothing ever fires.
 */
export function inngestConfig(env: Env = process.env, opts: { requireSigningKey?: boolean } = {}): InngestConfig {
  const baseUrl = env["INNGEST_BASE_URL"]?.trim();
  if (!baseUrl) {
    return { ok: false, reason: "INNGEST_BASE_URL is unset — refusing to fall back to localhost:8288, where crons register against nothing and never fire" };
  }
  const dev = env["INNGEST_DEV"];
  if (dev !== "1" && dev !== "0") {
    return { ok: false, reason: "INNGEST_DEV must be 1 (dev mode) or 0 with INNGEST_SIGNING_KEY (signed mode)" };
  }
  if (!env["INNGEST_SIGNING_KEY"]?.trim() && (dev === "0" || opts.requireSigningKey)) {
    const why = dev === "0" ? "signed mode (INNGEST_DEV=0) needs INNGEST_SIGNING_KEY, or every invocation is rejected" : "the Connect gateway refuses the worker without it";
    return { ok: false, reason: `INNGEST_SIGNING_KEY is unset — ${why}` };
  }
  return { ok: true, baseUrl, signed: dev === "0" };
}

/**
 * CONSTRAINT: a self-hosted server advertises its gateway as `ws://<host>:8289`,
 * which a TLS proxy does not publish; the proxy routes `/v0/connect` on 443 to it.
 * An https base dials `wss://<host>/v0/connect`; a plain-http local server keeps its own.
 */
export function gatewayUrlFor(baseUrl: string): string | undefined {
  const url = new URL(baseUrl);
  return url.protocol === "https:" ? `wss://${url.host}/v0/connect` : undefined;
}

export interface InngestApp {
  spec: InngestAppSpec;
  config: InngestConfig;
  /** Null when the config refused; `config.reason` says why. */
  client: Inngest | null;
}

/**
 * The client, built the same way for every app. `checkpointing: false` keeps one
 * step per request: v4's default falls back to async after five minutes over
 * Connect, and a job holding one step for twenty minutes lost every run to it.
 */
export function createInngestApp(spec: InngestAppSpec, env: Env = process.env): InngestApp {
  const config = inngestConfig(env, { requireSigningKey: spec.requireSigningKey === true });
  if (!config.ok) return { spec, config, client: null };
  const eventKey = env["INNGEST_EVENT_KEY"]?.trim();
  const signingKey = env["INNGEST_SIGNING_KEY"]?.trim();
  const client = new Inngest({
    id: spec.id,
    baseUrl: config.baseUrl,
    // Explicit: v4 defaults to cloud mode, so the mode follows INNGEST_DEV exactly.
    isDev: !config.signed,
    checkpointing: false,
    ...(eventKey ? { eventKey } : {}),
    ...(signingKey ? { signingKey } : {}),
  });
  return { spec, config, client };
}

/** What `connect()` from `inngest/connect` takes for this app. Throws for a Serve app or a refused config. */
export function connectOptions(app: InngestApp, functions: unknown[], instanceId: string): ConnectHandlerOptions {
  if (app.spec.transport !== "connect") throw new Error(`${app.spec.id} is a Serve app; it does not dial Connect`);
  if (!app.client || !app.config.ok) throw new Error(`${app.spec.id}: Inngest is off — ${app.config.ok ? "no client" : app.config.reason}`);
  const gatewayUrl = gatewayUrlFor(app.config.baseUrl);
  return {
    apps: [{ client: app.client, functions: functions as never }],
    instanceId,
    // The app owns shutdown and closes the connection first in its own drain.
    handleShutdownSignals: [],
    ...(gatewayUrl ? { gatewayUrl } : {}),
  };
}

/** Why a PUT sync of this app must not happen, or null when it may. */
export function putRefusal(app: { id: string; transport: Transport }, serveUrl: string): string | null {
  if (app.transport === "connect") {
    return `${app.id} is a Connect app: it re-registers by reconnecting, and a PUT re-registers it as SERVE behind a proxy's ~100 s request cut`;
  }
  const url = new URL(serveUrl);
  if (url.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(url.hostname)) {
    return `${app.id} would register on ${url.protocol}// and the server would call it there; register over https`;
  }
  return null;
}

/** `PUT <serveUrl>`: the one sync path, refused for a Connect app before any request. */
export async function putSync(
  app: { id: string; transport: Transport },
  serveUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ status: number; body: string }> {
  const refused = putRefusal(app, serveUrl);
  if (refused) throw new Error(`PUT sync refused: ${refused}`);
  const res = await fetchImpl(serveUrl, { method: "PUT", signal: AbortSignal.timeout(20_000) });
  return { status: res.status, body: await res.text().catch(() => "") };
}

type Configurable = { getConfig(o: { baseUrl: URL; appPrefix: string; isConnect?: boolean }): unknown[] };

/** How many functions the server should hold for these: each one plus its onFailure shadow. */
export function declaredCount(appId: string, functions: readonly unknown[]): number {
  const baseUrl = new URL("http://127.0.0.1/inngest");
  return functions.reduce<number>((n, fn) => n + (fn as Configurable).getConfig({ baseUrl, appPrefix: appId, isConnect: true }).length, 0);
}

/**
 * A Serve app's deploy step: PUT, then read the count back. Ends with declared
 * and registered equal, or throws naming the gap, so the deploy goes red.
 */
export async function syncServeApp(
  app: InngestApp,
  serveUrl: string,
  functions: readonly unknown[],
  readRegistered: (appId: string) => Promise<number | null>,
  fetchImpl: typeof fetch = fetch,
): Promise<{ declared: number; registered: number }> {
  const declared = declaredCount(app.spec.id, functions);
  const put = await putSync(app.spec, serveUrl, fetchImpl);
  if (put.status < 200 || put.status >= 300) throw new Error(`${app.spec.id}: PUT ${serveUrl} answered ${put.status}: ${put.body.slice(0, 200)}`);
  const registered = await readRegistered(app.spec.id);
  if (registered !== declared) {
    throw new Error(`${app.spec.id}: declares ${declared} function(s), the server registered ${registered ?? "none"} after the PUT — gap ${declared - (registered ?? 0)}`);
  }
  return { declared, registered };
}

/** The event an app sends at boot with its declared count. */
export const DECLARED_EVENT = "factory/inngest.declared";

export interface DeclaredData {
  app: string;
  declared: number;
  build: string;
}

/** Send the declared count. Never throws: a boot must not fail on a report; the check sees it missing. */
export async function publishDeclared(app: InngestApp, functions: readonly unknown[], build: string): Promise<{ ok: true; data: DeclaredData } | { ok: false; reason: string }> {
  if (!app.client) return { ok: false, reason: app.config.ok ? "no client" : app.config.reason };
  const data: DeclaredData = { app: app.spec.id, declared: declaredCount(app.spec.id, functions), build };
  try {
    await app.client.send({ name: DECLARED_EVENT, data });
    return { ok: true, data };
  } catch (err) {
    return { ok: false, reason: (err as Error)?.message ?? String(err) };
  }
}

/** Whether a cron is held, read at the start of every run. */
export interface CronFlags {
  paused(name: string): boolean | Promise<boolean>;
}

/** Flags from one env value: a comma list of cron names, or `all`. Read per call, so a merged-in value counts. */
export function envCronFlags(read: () => string | undefined): CronFlags {
  return {
    paused(name) {
      const held = String(read() ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      return held.includes("all") || held.includes(name);
    },
  };
}

/** The result a held run returns instead of running. */
export interface CronHeld {
  held: string;
}

/**
 * Wrap a cron's handler so a paused flag returns `{ held }` before any work.
 * Every run is held, a hand-fired one too: clearing the flag is the way back.
 */
export function holdWhenPaused<A extends unknown[], R>(flags: CronFlags, name: string, handler: (...args: A) => Promise<R>): (...args: A) => Promise<R | CronHeld> {
  return async (...args) => ((await flags.paused(name)) ? { held: name } : handler(...args));
}
