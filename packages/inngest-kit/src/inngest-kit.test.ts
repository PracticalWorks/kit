// The kit's guards. A Connect app is never PUT, a Serve app registers
// over https and a gap after its PUT is red, a paused cron runs nothing, and the
// declared count is what the server will hold (each function plus its shadow).
import { describe, expect, it, vi } from "vitest";
import {
  connectOptions,
  createInngestApp,
  declaredCount,
  envCronFlags,
  holdWhenPaused,
  Inngest,
  publishDeclared,
  putRefusal,
  putSync,
  syncServeApp,
  type InngestApp,
} from "./index.js";

const ENV = { INNGEST_BASE_URL: "https://inngest.example.test", INNGEST_DEV: "1", INNGEST_SIGNING_KEY: "stub-signing-key" };
const okFetch = () => vi.fn(async () => new Response('{"message":"Successfully registered"}', { status: 200 })) as unknown as typeof fetch;

function twoFunctions(client: Inngest) {
  return [
    client.createFunction({ id: "with-shadow", onFailure: async () => {}, triggers: [{ cron: "0 9 * * *" }] }, async () => "ok"),
    client.createFunction({ id: "plain", triggers: [{ event: "x/y" }] }, async () => "ok"),
  ];
}

describe("the client, Connect or Serve", () => {
  it("builds one way: dev mode from INNGEST_DEV=1, checkpointing off, the TLS gateway for Connect", () => {
    const app = createInngestApp({ id: "kit-test", transport: "connect" }, ENV);
    expect((app.client as unknown as { options: Record<string, unknown> }).options).toMatchObject({ id: "kit-test", isDev: true, checkpointing: false });
    const opts = connectOptions(app, [], "kit-test-1");
    expect(opts).toMatchObject({ instanceId: "kit-test-1", handleShutdownSignals: [], gatewayUrl: "wss://inngest.example.test/v0/connect" });
  });

  it("refuses a client with no signing key when the app requires one, and Connect for a Serve app", () => {
    const { INNGEST_SIGNING_KEY: _key, ...noKey } = ENV;
    expect(createInngestApp({ id: "kit-test", transport: "connect", requireSigningKey: true }, noKey).client).toBeNull();
    expect(createInngestApp({ id: "kit-test", transport: "connect" }, noKey).client).not.toBeNull();
    expect(() => connectOptions(createInngestApp({ id: "kit-test", transport: "serve" }, ENV), [], "i")).toThrow(/Serve app/);
  });
});

describe("PUT sync", () => {
  it("is refused for a Connect app before any request is made", async () => {
    const fetchImpl = okFetch();
    await expect(putSync({ id: "connect-app", transport: "connect" }, "https://connect-app.example.test/inngest", fetchImpl)).rejects.toThrow(/Connect app.*re-registers it as SERVE/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("is refused over plain http to anything but this machine", async () => {
    expect(putRefusal({ id: "a", transport: "serve" }, "http://serve-app.example.test/inngest")).toMatch(/register over https/);
    expect(putRefusal({ id: "a", transport: "serve" }, "http://localhost:3000/inngest")).toBeNull();
    const fetchImpl = okFetch();
    await expect(putSync({ id: "a", transport: "serve" }, "https://a.example.test/inngest", fetchImpl)).resolves.toMatchObject({ status: 200 });
    expect(fetchImpl).toHaveBeenCalledWith("https://a.example.test/inngest", expect.objectContaining({ method: "PUT" }));
  });
});

describe("the declared count", () => {
  const app = createInngestApp({ id: "kit-test", transport: "serve" }, ENV);
  const functions = twoFunctions(app.client!);

  it("counts each function and its onFailure shadow, as the server will", () => {
    expect(declaredCount("kit-test", functions)).toBe(3);
  });

  it("a Serve deploy ends with declared and registered equal, or red naming the gap", async () => {
    await expect(syncServeApp(app, "https://a.example.test/inngest", functions, async () => 3, okFetch())).resolves.toEqual({ declared: 3, registered: 3 });
    await expect(syncServeApp(app, "https://a.example.test/inngest", functions, async () => 2, okFetch())).rejects.toThrow(
      "kit-test: declares 3 function(s), the server registered 2 after the PUT — gap 1",
    );
    const refused = vi.fn(async () => new Response("no", { status: 500 })) as unknown as typeof fetch;
    await expect(syncServeApp(app, "https://a.example.test/inngest", functions, async () => 3, refused)).rejects.toThrow(/answered 500/);
  });

  it("is sent at boot, and a send that fails is reported, never thrown", async () => {
    const send = vi.spyOn(app.client!, "send").mockResolvedValueOnce({ ids: ["e1"] } as never);
    await expect(publishDeclared(app, functions, "abc1234")).resolves.toEqual({ ok: true, data: { app: "kit-test", declared: 3, build: "abc1234" } });
    expect(send).toHaveBeenCalledWith({ name: "factory/inngest.declared", data: { app: "kit-test", declared: 3, build: "abc1234" } });
    send.mockRejectedValueOnce(new Error("401 event key"));
    await expect(publishDeclared(app, functions, "abc1234")).resolves.toEqual({ ok: false, reason: "401 event key" });
    const off: InngestApp = { spec: app.spec, config: { ok: false, reason: "INNGEST_BASE_URL is unset" }, client: null };
    await expect(publishDeclared(off, functions, "abc1234")).resolves.toEqual({ ok: false, reason: "INNGEST_BASE_URL is unset" });
  });
});

describe("cron flags", () => {
  it("a paused cron returns held and runs nothing; the rest run", async () => {
    let value: string | undefined = " other, nightly ";
    const flags = envCronFlags(() => value);
    const work = vi.fn(async () => "ran");
    const nightly = holdWhenPaused(flags, "nightly", work);
    await expect(nightly()).resolves.toEqual({ held: "nightly" });
    await expect(holdWhenPaused(flags, "hourly", work)()).resolves.toBe("ran");
    expect(work).toHaveBeenCalledTimes(1);
    value = "all";
    await expect(holdWhenPaused(flags, "hourly", work)()).resolves.toEqual({ held: "hourly" });
    value = undefined;
    await expect(nightly()).resolves.toBe("ran");
  });
});
