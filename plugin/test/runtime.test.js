import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  applyWristClawAccountConfig,
  buildWristClawPrompt,
  classifyMediaType,
  formatAmbientContext,
  loadExtensionDefinitions,
  parseWatchPublicKey,
  resolveWristClawAccount,
  validateWristClawSetupInput,
  WristClawRelayClient
} from "../wristclaw-runtime.js";
import { MSG, WristClawCrypto, decodePacket, encodePacket } from "../protocol.js";

test("setup config maps OpenClaw generic --url and --token into a wristclaw account", () => {
  const cfg = applyWristClawAccountConfig({
    cfg: {},
    accountId: "default",
    input: {
      url: "wss://relay.wristwatch.app/ws",
      token: "01234567-89ab-cdef-0123-456789abcdef",
      name: "Watch"
    }
  });
  const account = resolveWristClawAccount(cfg, "default");
  assert.equal(account.relayUrl, "wss://relay.wristwatch.app/ws");
  assert.equal(account.sessionId, "01234567-89ab-cdef-0123-456789abcdef");
  assert.equal(account.name, "Watch");
  assert.equal(account.terse, true);
});

test("ambient context keeps unavailable signals explicit", () => {
  const lines = formatAmbientContext({
    ts: "2026-05-08T08:00:00Z",
    location: { status: "disabled", reason: "user disabled" },
    nowPlaying: { status: "ok", title: "Song", artist: "Artist" },
    battery: { status: "ok", level: 0.42, charging: false },
    connectivity: { status: "pending", reason: "starting" },
    heartRate: { status: "ok", bpm: 77, measuredAt: "now" }
  });
  assert(lines.includes("- location: disabled (user disabled)"));
  assert(lines.includes("- now playing: Song - Artist"));
  assert(lines.includes("- battery: 42% (on battery)"));
  assert(lines.includes("- connectivity: pending (starting)"));
});

test("prompt encodes watch brevity and supported modes", () => {
  const prompt = buildWristClawPrompt({
    userText: "What now?",
    ambientContext: {},
    terse: true
  });
  assert.match(prompt, /surface: Apple Watch/);
  assert.match(prompt, /supported outbound modes: text, audio, image thumbnails, and extension-scoped responses/);
  assert.match(prompt, /default style: concise/);
  assert.match(prompt, /\[user message\]\nWhat now\?/);
});

test("extension loader strips invalid entries but keeps agent prompts for runtime use", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wristclaw-ext-"));
  const file = path.join(dir, "extensions.json");
  fs.writeFileSync(file, JSON.stringify([{ id: "ext-one", title: "One", agentPrompt: "Do one" }, { title: "bad" }]));
  const extensions = loadExtensionDefinitions(file);
  assert.equal(extensions.length, 1);
  assert.equal(extensions[0].agentPrompt, "Do one");
});

test("media content types map to watch response frames", () => {
  assert.equal(classifyMediaType("audio/mp4"), MSG.AUDIO_RESPONSE);
  assert.equal(classifyMediaType("image/jpeg"), MSG.IMAGE_THUMBNAIL);
  assert.equal(classifyMediaType("application/pdf"), MSG.TEXT_RESPONSE);
});

const SESSION_ID = "01234567-89ab-cdef-0123-456789abcdef";

// A relay client wired to an in-memory socket, with its key state in a
// throwaway HOME so nothing touches ~/.openclaw.
async function startClient(t, { watchPublicKey } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "wristclaw-home-"));
  const previousHome = process.env.HOME;
  process.env.HOME = home;
  t.after(() => {
    process.env.HOME = previousHome;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const cfg = applyWristClawAccountConfig({
    cfg: {},
    accountId: "default",
    input: { token: SESSION_ID, ...(watchPublicKey ? { bindPublicKey: watchPublicKey } : {}) }
  });
  const account = {
    ...resolveWristClawAccount(cfg, "default"),
    extensionsPath: path.join(home, "extensions.json"),
    mediaDir: path.join(home, "media")
  };
  const client = new WristClawRelayClient({ account, cfg, runtime: {}, accountId: "default" });
  const sent = [];
  client.ws = { readyState: WebSocket.OPEN, send: (data) => sent.push(decodePacket(Buffer.from(data))) };
  client.crypto = await client.loadOrCreateCrypto();
  const peerPath = path.join(home, ".openclaw", "wristclaw", "host-keys", "default.peer.pub");
  return { client, sent, peerPath };
}

function handshakeFrom(device) {
  return encodePacket({ sessionId: SESSION_ID, type: MSG.HANDSHAKE, seq: 1, ciphertext: device.publicKeyRaw });
}

// True when a frame encrypted by `device` is one the host can read.
function hostCanRead(client, device) {
  device.completeHandshake(client.crypto.publicKeyRaw);
  const { nonce, ciphertext } = device.encrypt(Buffer.from("ping"));
  try {
    return client.crypto.decrypt(nonce, ciphertext).toString() === "ping";
  } catch {
    return false;
  }
}

test("watch public key is accepted as base64, URL-safe base64, or hex and stored as base64", () => {
  const raw = new WristClawCrypto().publicKeyRaw;
  const base64 = raw.toString("base64");
  for (const form of [base64, base64.replace(/=+$/, ""), raw.toString("base64url"), raw.toString("hex")]) {
    assert.deepEqual(parseWatchPublicKey(form), raw);
    assert.equal(validateWristClawSetupInput({ input: { bindPublicKey: form } }), null);
    const cfg = applyWristClawAccountConfig({ cfg: {}, accountId: "default", input: { bindPublicKey: form } });
    assert.equal(resolveWristClawAccount(cfg, "default").watchPublicKey, base64);
  }
});

test("a malformed watch public key is refused at setup instead of leaving the account unpinned", () => {
  for (const bad of ["not-a-key", Buffer.alloc(31, 7).toString("base64"), "zz".repeat(32)]) {
    assert.equal(parseWatchPublicKey(bad), null);
    assert.match(validateWristClawSetupInput({ input: { bindPublicKey: bad } }), /watch public key/);
    assert.throws(() => applyWristClawAccountConfig({ cfg: {}, accountId: "default", input: { bindPublicKey: bad } }));
  }
});

test("a pinned account pairs with the pinned watch and ignores a handshake from any other key", async (t) => {
  const watch = new WristClawCrypto();
  const other = new WristClawCrypto();
  const { client, sent } = await startClient(t, { watchPublicKey: watch.publicKeyRaw.toString("base64") });

  await client.handleRaw(handshakeFrom(watch));
  assert.equal(hostCanRead(client, watch), true);
  const repliesAfterWatch = sent.length;

  await client.handleRaw(handshakeFrom(other));
  assert.equal(sent.length, repliesAfterWatch, "no handshake reply to an unpinned key");
  assert.equal(hostCanRead(client, other), false);
  assert.equal(hostCanRead(client, watch), true, "the pinned watch is not locked out");
});

test("a pinned account derives its shared secret from the pin, not from the cached peer key", async (t) => {
  const watch = new WristClawCrypto();
  const other = new WristClawCrypto();
  const { client, peerPath } = await startClient(t, { watchPublicKey: watch.publicKeyRaw.toString("hex") });
  fs.mkdirSync(path.dirname(peerPath), { recursive: true });
  fs.writeFileSync(peerPath, other.publicKeyRaw);

  client.crypto = await client.loadOrCreateCrypto();
  assert.equal(hostCanRead(client, watch), true);
  assert.equal(hostCanRead(client, other), false);
});

test("a pin that cannot be parsed fails closed rather than accepting handshakes", async (t) => {
  const { client } = await startClient(t);
  client.account.watchPublicKey = "not-a-key";
  await assert.rejects(client.handleRaw(handshakeFrom(new WristClawCrypto())), /watch public key/);
  await assert.rejects(client.loadOrCreateCrypto(), /watch public key/);
});

test("an account with no pin keeps accepting the latest handshake", async (t) => {
  const first = new WristClawCrypto();
  const second = new WristClawCrypto();
  const { client } = await startClient(t);
  await client.handleRaw(handshakeFrom(first));
  assert.equal(hostCanRead(client, first), true);
  await client.handleRaw(handshakeFrom(second));
  assert.equal(hostCanRead(client, second), true);
});
