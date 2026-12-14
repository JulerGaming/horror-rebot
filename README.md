# Bismuth Assistant

A multifunctional Discord bot created by JulerGT for the Horror Remake server, offering fun commands, utility functions, and voice channel interactions.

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
# Optional: use a specific Fish Audio voice model
FISH_REFERENCE_ID=your-fish-audio-reference-id
```
## Usage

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
