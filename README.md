# Bismuth Assistant

A multifunctional Discord bot created by JulerGT for the Bismuth server, offering fun commands, utility functions, and voice channel interactions.

## Description

Bismuth Assistant is a Discord bot designed to enhance server experiences with a variety of features. It provides entertaining commands, practical utilities, and voice channel capabilities for seamless server management and member engagement.

## Features

- Fun and interactive commands
- Utility functions for server management
- Voice channel interactions
- Discord server integration

## Installation

1. Clone the repository:
```
git clone https://github.com/JulerGaming/horror-rebot.git
```
2. Install dependencies:
```
npm install
```
3. Create .env
4. Inside .env
```
BOT_TOKEN=your-bot-token-here
FISH_API_KEY=your-fish-audio-api-key
COMETAPI_KEY=your-comet-api-key
# Optional video model (must support Comet's /v1/videos API)
COMET_VIDEO_MODEL=doubao-seedance-2-0
# Optional: use a specific Fish Audio voice model
FISH_REFERENCE_ID=your-fish-audio-reference-id
```
## Usage

During an active live call, reply to a Bismuth Assistant message in that voice
channel's text chat to send your text to GPT Live. You must be in the same voice
channel. Caller-only calls accept the caller's replies; group calls accept replies
from participants under their own permissions. Mention notifications can be off.

Ask the assistant to generate a video to use `generateVideo` in text chat or
live calls. It submits a CometAPI task, polls for completion (up to 15 minutes),
and attaches the MP4. Non-owner users have a separate five-video daily limit
(midnight UTC), prompt moderation, and the existing video watermark. Failed
generations refund the local quota. Downloads are limited to 25 MiB; Discord's
upload limit still applies. Configure `COMETAPI_KEY` before use.

Video references: pass public HTTPS image URLs in `referenceUrls`, or PNG/JPEG/WebP
Base64 images or current-reply screenshot IDs in `referenceImageBufs`. Choose one
image input format per request. MP4 URLs go in `referenceVideoUrls`. Empty arrays
keep text-only generation. The default model accepts 9 images and 3 videos;
reference videos must total 2–15 seconds and less than 50 MB. Mention `@Image1`
or `@Video1` in the prompt to describe each reference's role. Other configured
models must support these Comet reference fields and may impose different limits.

API flow: https://apidoc.cometapi.com/guides/webhook-and-polling-for-video-generation

### Native canvas and sound rendering

The bot can call `render_canvas` and `render_sound` from text chat or live calls
to create PNG and WAV attachments entirely in memory, without source edits,
shell commands, or restarts. For example, ask “Draw a red warning icon on a
transparent background” or “Make a two-second rising sci-fi alarm sound.”
Live calls post the files in the call's text channel; WAVs are not played in voice.

Both tools take an output `name` (without extension) and a `spec_json` string:

- Canvas: `{"width":256,"height":256,"shapes":[{"type":"circle","x":128,"y":128,"radius":100,"color":"#ff0000"}]}`.
  Supports rectangles, circles, lines and sans-serif text, drawn in order.
  Omit `background` for transparency. Colors use `#RRGGBB` or `#RRGGBBAA`.
  Limits: 2048×2048 pixels and 500 shapes.
- Sound: `{"duration":2,"notes":[{"start":0,"duration":2,"frequency":220,"endFrequency":880,"volume":0.3,"wave":"sine"}]}`.
  Supports overlapping sine, square, triangle, sawtooth and noise notes with
  optional pitch sweeps. Output is mono 22050 Hz, 16-bit PCM with short fades
  and peak normalization. Limits: 30 seconds, 128 notes and 120 seconds of
  combined note duration.

Specifications are limited to 64 KiB and output files to 8 MiB. These are
declarative renderers: they do not execute JavaScript or load files or URLs.
Run renderer checks with `node --test tests/native-renderer.test.cjs`.

To include generated media directly in `build_addon_zip`, set a PNG entry's
`data` to `@canvas:` followed by its JSON drawing specification, or a WAV
entry's `data` to `@sound:` followed by its JSON sound specification. Raw
base64 PNG/WAV entries and the `@chase`/`@kill` sound presets also work.
Rendering and packaging happen in memory with the existing 10 MiB ZIP limit.

### Live voice tools

Wake-word voice replies and individual `!call` sessions use the chat system prompt
and the same tools as text chat, including custom skills. GPT-Live delegates tools
to its Responses backend; the bot runs the existing handlers with the caller's
Discord identity and permission checks. Image results reach the backend as images,
and call attachments are posted in the text channel where the call started.

`!call everyone` transcribes each Discord speaker's separate audio stream and binds
their requests to their authenticated Discord ID. Custom skills belong to that
speaker, and image generation uses their quota: owner requests keep the existing
unlimited/no-watermark exemption, while other users have the daily limit and watermark.
Claiming another person's identity in speech does not change tool ownership. Replies
and requested skill results are shared with the call. Group browsing uses a fresh
temporary profile with downloads disabled; sandbox access, saved logins and moderation
actions still require an individual call or text.

Voice transcription uses `gpt-transcribe`. Silence, very weak audio and isolated
clicks are skipped before transcription. Leading/trailing silence is trimmed with
200 ms of padding; uncertain-language output, obvious repetition loops and implausibly
long transcripts are discarded before they reach tools. These checks reduce false
transcripts but cannot guarantee accuracy; very quiet speech may need to be repeated.
Tool calls run sequentially, duplicate call IDs are ignored, and hanging up prevents
queued calls from running. An already-started action may finish; voice failures
after tool execution are not automatically retried through text chat.

During `!call` and `!call everyone`, GPT-Live also has an `end_call` tool. It can
hang up when asked or when the conversation is finished. This stops the call,
disconnects the bot, and posts “Disconnected — Bismuth ended the call.” In group
calls it ends the call for everyone. This tool is not available in ordinary text
chat or wake-word replies.

### Custom skills

Ask the bot to create, list, read, edit, load or use a skill. Skills persist under
`skills/{Discord user ID}/{skill ID}/` in the application root. The executing
sender determines ownership; skill IDs come from folder names. These private
runtime files are excluded from Git and the bot's source browsing tools.

To rename a skill, use `edit_skill` with its current `id` and a `new_name`.
Set `file` and `content` to `null` for a rename only, or supply both to edit a file
at the same time. Set `new_name` to `null` for an ordinary file edit. Renaming
moves the entire skill folder, preserves its files and owner, and changes its ID;
use the returned ID for later calls. Existing skill names cannot be overwritten.

Instruction skills contain `instructions.md` with plain English guidance. Loading
or using one returns the instructions for the AI to apply to the current task.
Code skills require `main.js` and may include helper `.js` files in subfolders.
For example, ask the bot to save these files as a code skill:

```js
// main.js
const { double } = require('./lib/math');
skill.exports = {
    calculate(input) {
        return { answer: double(input.number), owner: skill.owner, id: skill.id };
    }
};
```

```js
// lib/math.js
module.exports = { double: number => number * 2 };
```

All files receive the same `skill` global. Helpers can add functions directly to
`skill.exports`; `module.exports` is available for relative CommonJS imports.
`skill.id` and `skill.owner` are read-only metadata supplied by the app. No metadata
file is needed. `loadCodeSkill(userId, skillId)` from `custom-skills.js` returns
`{ id, owner, exports }`, with async host wrappers for exported functions:

```js
const { loadCodeSkill } = require('./custom-skills');
const loaded = await loadCodeSkill('123456789', 'math');
const answer = await loaded.exports.calculate({ number: 21 });
```

Code runs inside a QuickJS WebAssembly sandbox in the main Node process, rather
than through native Node `require`. Only relative imports within that skill are
available. Node packages, filesystem, network, environment variables, Discord
objects and timers are not exposed. Skill functions must return synchronous,
JSON-serializable results; promises are rejected. Each call initializes fresh
state from the loaded source snapshot. Loading again (including `use_skill`)
picks up saved edits. Loading evaluates `main.js` to discover its exports.

Limits: 100 skills per user, 32 files per skill, 64 KiB per file/input/output,
512 KiB total source, 16 MiB execution memory, and a 500 ms execution deadline.
Execution is synchronous within Node during that bounded interval. Saved
instructions and code results do not grant additional bot permissions.

Run the skill tests with `node --test tests/custom-skills.test.cjs`.

### Reasoning effort

Use `/reasoning-effort effort:High` to give the AI more time to think, or pick
**Low** for faster replies. Choose **Default** to clear your preference and use
the model’s own setting. This leaves your chat and image model choices unchanged.

Your choice follows you across servers and DMs, including individual voice
requests and new caller-only calls. Group calls and models that don’t support
your chosen level use the model’s default.

### Screenshot galleries

Browser previews remain visible in Discord while the bot is Working. Once it has
Worked, it removes those attachments and adds **See page screenshots**. The gallery
keeps the latest ten previews for 24 hours and requires Discord sign-in as the user
who initiated that reply. Both the HTML page and image URLs enforce this check.

Configure `DISCORD_CLIENT_ID` (or the existing `BOT_ID`) and
`DISCORD_CLIENT_SECRET` in the bot's environment. Use the application's OAuth2
client secret, not its bot token. Register this exact OAuth2 redirect URI in the
Discord Developer Portal:

`https://assistant.bismuthrr.net/page-screenshots-auth/callback`

Point that HTTPS hostname to the bot's existing Express server on port 3000,
forwarding `/page-screenshots/`, `/page-screenshots-login/`, and
`/page-screenshots-auth/` and preserving cookies/query strings. These routes use
Discord login; the existing admin UI retains its Basic authentication. Missing
OAuth configuration fails closed. Gallery data is stored in the ignored
`screenshot-gallery-data/` directory and expired files are cleaned hourly.
Restarting the bot requires signing in again but does not erase unexpired galleries.

Run the gallery authorization checks with
`node --test tests/screenshot-gallery.test.cjs`.

Run the bot:
```
pm2 start ecosystem.config.js
```
Alternative way:
```
npm start
```

Follow the on-screen prompts or use Discord commands to interact with the bot.

## Contributing

Contributions are welcome! Please fork the repository and submit a pull request.

## License

This project is licensed under the MIT License.
