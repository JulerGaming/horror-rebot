// Temporary mobile setup page. Remove this module and its registration after setup.
const fs = require('node:fs');
const { randomBytes } = require('node:crypto');

function saveCredentials(envPath, clientId, clientSecret) {
    if (!/^\d{15,22}$/.test(clientId) || !/^[A-Za-z0-9._~+/=-]{8,512}$/.test(clientSecret)) {
        throw new Error('Invalid Discord credentials format');
    }
    let content = '';
    try { content = fs.readFileSync(envPath, 'utf8'); } catch (err) { if (err.code !== 'ENOENT') throw err; }
    const newline = content.includes('\r\n') ? '\r\n' : '\n';
    // Preserve unrelated configuration and replace all duplicate definitions.
    for (const [key, value] of Object.entries({ DISCORD_CLIENT_ID: clientId, DISCORD_CLIENT_SECRET: clientSecret })) {
        const pattern = new RegExp(`^(?:export\\s+)?${key}\\s*=.*$`, 'gm');
        content = content.replace(pattern, '').replace(/\r?\n$/, '');
        content += `${newline}${key}=${value}${newline}`;
    }
    const temporary = `${envPath}.discord-setup.tmp`;
    try {
        fs.writeFileSync(temporary, content, { mode: 0o600 });
        fs.renameSync(temporary, envPath);
    } catch (err) {
        try { fs.unlinkSync(temporary); } catch { /* No temporary file to clean up. */ }
        throw err;
    }
}

function registerTemporaryDiscordSetup(app, express, envPath) {
    const route = '/tools/discord-setup';
    const origin = 'https://assistant.bismuthrr.net';
    const pending = new Map();
    let saved = false;
    const secureHeaders = (req, res, next) => {
        res.setHeader('Cache-Control', 'no-store');
        // Native form POSTs need their same-origin Origin header for CSRF checks.
        // no-referrer turns it into "null", rejecting legitimate submissions.
        res.setHeader('Referrer-Policy', 'same-origin');
        res.setHeader('X-Robots-Tag', 'noindex, nofollow');
        res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
        next();
    };
    const done = res => res.type('html').send('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Discord setup saved</title><h1>Credentials saved</h1><p>Discord sign-in is configured in the running bot and saved for restarts. Tell Codex to remove this temporary setup page.</p>');
    // Registered after the existing admin authentication middleware.
    app.get(route, secureHeaders, (req, res) => {
        if (saved) return done(res);
        for (const [key, expiry] of pending) if (expiry <= Date.now()) pending.delete(key);
        if (pending.size >= 50) return res.sendStatus(429);
        const csrf = randomBytes(32).toString('hex');
        pending.set(csrf, Date.now() + 15 * 60 * 1000);
        res.cookie('__Host-discord-setup', csrf, { httpOnly: true, secure: true, sameSite: 'strict', path: '/', maxAge: 15 * 60 * 1000 });
        res.type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Discord sign-in setup</title><style>body{font:16px system-ui;max-width:540px;margin:40px auto;padding:0 20px;background:#11141b;color:#eef0f6}label{display:block;margin-top:24px}input,button{box-sizing:border-box;width:100%;padding:14px;font:inherit;margin-top:8px;border-radius:8px}button{margin-top:28px;background:#5865f2;color:white;border:0}code{overflow-wrap:anywhere}p{line-height:1.5}</style></head><body><h1>Discord sign-in setup</h1><p>Enter your application's OAuth2 client ID and client secret. The secret is saved on the bot host and is never displayed here.</p><p>In the Discord Developer Portal, register this redirect URI:<br><code>${origin}/page-screenshots-auth/callback</code></p><form method="post" action="${route}" autocomplete="off"><input type="hidden" name="csrf" value="${csrf}"><label>Client ID<input name="clientId" inputmode="numeric" pattern="[0-9]{15,22}" required></label><label>Client secret<input name="clientSecret" type="password" autocomplete="new-password" maxlength="512" required></label><button type="submit">Save credentials</button></form></body></html>`);
    });
    app.post(route, secureHeaders, express.urlencoded({ extended: false, limit: '4kb' }), (req, res) => {
        if (saved) return res.status(409).send('Setup is already complete.');
        const csrf = req.body?.csrf;
        const cookie = (req.headers.cookie || '').split(';').map(item => item.trim())
            .find(item => item.startsWith('__Host-discord-setup='))?.slice('__Host-discord-setup='.length);
        if (req.headers.origin !== origin || typeof csrf !== 'string' || cookie !== csrf || !(pending.get(csrf) > Date.now())) {
            return res.status(403).send('Setup form expired or invalid. Reload the setup page.');
        }
        const clientId = req.body.clientId;
        const clientSecret = req.body.clientSecret;
        if (typeof clientId !== 'string' || typeof clientSecret !== 'string' || !/^\d{15,22}$/.test(clientId) || !/^[A-Za-z0-9._~+/=-]{8,512}$/.test(clientSecret)) {
            return res.status(400).send('Check the client ID and OAuth2 client secret, then try again.');
        }
        try {
            saveCredentials(envPath, clientId, clientSecret);
            process.env.DISCORD_CLIENT_ID = clientId;
            process.env.DISCORD_CLIENT_SECRET = clientSecret;
            saved = true;
            pending.clear();
            res.clearCookie('__Host-discord-setup', { secure: true, httpOnly: true, sameSite: 'strict', path: '/' });
            return done(res);
        } catch (err) {
            console.warn('Discord setup could not save credentials:', err.code || 'write failed');
            return res.status(500).send('Could not save credentials. Contact the bot owner.');
        }
    });
}

module.exports = { registerTemporaryDiscordSetup, saveCredentials };
