# @wristclaw/openclaw

OpenClaw channel plugin for [WristClaw](https://wristclaw.app) — a native
Apple Watch / iPhone client that talks to an OpenClaw agent over an
end-to-end-encrypted WebSocket relay.

This package adds a `wristclaw` channel to OpenClaw. After installing, the
agent can:

- accept paired watches as authenticated peers
- receive voice transcripts and ambient context from the wrist
- ship text, audio (Kokoro/Piper TTS), image thumbnails, and custom
  extension shortcuts back to the watch

The watch and iPhone clients are distributed via TestFlight from
[wristclaw.app](https://wristclaw.app); the relay is open source at
[salam/WristClaw](https://github.com/salam/WristClaw/tree/main/relay).

## Install

```sh
npm install -g @wristclaw/openclaw
openclaw plugins install $(npm root -g)/@wristclaw/openclaw
openclaw plugins registry --refresh
openclaw gateway restart
```

Or, to keep it scoped to a single OpenClaw instance:

```sh
cd ~/.openclaw
npm install @wristclaw/openclaw
openclaw plugins install ./node_modules/@wristclaw/openclaw
```

## Pair a watch

The pair screen in the WristClaw iOS/watchOS app shows three options
(Telegram bot, terminal, raw payload) — each produces the same
`wristclaw://pair?…` payload. The full pairing protocol, allowlist
behavior, and `--bind-public-key` flag are documented in the
[skill file](https://github.com/salam/WristClaw/blob/main/skill.md).

Passing `--bind-public-key "<publicKey from payload>"` to
`openclaw channels add` pins the channel to that watch: the key is stored
as `watchPublicKey` on the account, and a handshake from any other key is
ignored. To pin an account that is already paired, set
`channels.wristclaw.accounts.<id>.watchPublicKey` to the payload's
`publicKey` and restart the gateway.

## Customize prompts and intent routing

Per-turn prompt fragments (skill routing, hard rules, intent hints) are
loaded from a JSON config at startup. Resolution order:

1. `$WRISTCLAW_INTENTS_FILE`
2. `~/.openclaw/wristclaw-intents.json` — per-user overrides
3. `wristclaw-intents.default.json` — generic defaults bundled with the package

See `wristclaw-intents.default.json` in this package for the schema. To
customize: copy it to `~/.openclaw/wristclaw-intents.json`, add your skill
files / binaries / regexes, and restart the gateway.

## TTS

The channel tries voice synthesis in this order, falling through on failure:

1. **Local Kokoro / Piper** — best quality and fastest. Set
   `WRISTCLAW_KOKORO_BIN` / `WRISTCLAW_PIPER_BIN` if the binaries aren't
   already on `$PATH`. Kokoro covers English voices (`af_bella`, `am_adam`,
   …); Piper covers other languages (`karlsson` / `thorsten` for German,
   `siwis` for French, etc.).
2. **OpenClaw SDK provider** — uses whatever TTS provider OpenClaw is
   configured with (ElevenLabs, OpenAI, etc.). Set up in your OpenClaw
   `messages.media.audio.models`. Higher latency than local but no install.
3. **macOS `say` fallback** — always available on darwin, no setup. Quality
   is much lower than the options above but beats silent text-only replies
   on a fresh install. Each invocation logs an upgrade hint pointing at
   options 1 and 2.

On Linux with neither Kokoro/Piper nor an SDK provider configured, the watch
gets text-only replies (no audio frame).

## License

MIT. Copyright (c) 2026 Matthias Sala.
