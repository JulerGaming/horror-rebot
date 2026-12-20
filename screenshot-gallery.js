const fs = require('node:fs/promises');
const path = require('node:path');
const { randomBytes, createHash } = require('node:crypto');

const LIFETIME = 24 * 60 * 60 * 1000;
const escapeHtml = value => String(value).replace(/[&<>"']/g, char =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

module.exports = function createScreenshotGallery(app, directory) {
    const origin = 'https://assistant.bismuthrr.net';
    const redirectUri = `${origin}/page-screenshots-auth/callback`;
    const sessions = new Map();
    const pending = new Map();
    const cookieOptions = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' };
    const cookie = (req, name) => (req.headers.cookie || '').split(';').map(part => part.trim())
        .find(part => part.startsWith(`${name}=`))?.slice(name.length + 1);
    const sessionUser = req => {
        const session = sessions.get(cookie(req, '__Host-gallery-session'));
        return session && session.expiresAt > Date.now() ? session.userId : null;
    };
    const tokenPattern = /^[a-f0-9]{48}$/;
    const fileFor = token => path.join(directory, `${token}.json`);
    const headers = res => {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'");
    };
    const jobs = new Map();
    module.exports.openCommandView = ownerId => {
        if (!ownerId || jobs.size >= 100 || !process.env.DISCORD_CLIENT_SECRET || !(process.env.DISCORD_CLIENT_ID || process.env.BOT_ID)) throw new Error('Live viewer unavailable');
        const token = randomBytes(24).toString('hex');
        const job = { ownerId, screenshots: [], text: '', done: false, viewers: new Set() };
        jobs.set(token, job);
        let timer;
        const expire = ms => {
            clearTimeout(timer);
            timer = setTimeout(() => {
                jobs.delete(token);
                for (const res of job.viewers) res.end();
                job.text = '';
            }, ms);
            timer.unref();
        };
        expire(3600000);
        function write(chunk) {
            if (job.done || !jobs.has(token)) return;
            const text = String(chunk);
            job.text = (job.text + text).slice(-65536);
            for (const res of job.viewers) if (!res.write(text)) {
                job.viewers.delete(res);
                res.end();
            }
        }
        return { url: `${origin}/page-screenshots/${token}?utm_source=bismuth-assistant`, write,
            finish(status) {
                if (job.done || !jobs.has(token)) return;
                write(`\n[${status}]\n`);
                job.done = true;
                for (const res of job.viewers) res.end();
                expire(600000);
            }
        };
    };
    // Stream plain text, never executable HTML. Reuse the gallery OAuth callback.
    app.get('/page-screenshots/:token', (req, res, next) => {
        const job = jobs.get(req.params.token);
        if (!job) return next();
        headers(res);
        const id = sessionUser(req);
        if (!id) return res.redirect(`/page-screenshots-login/${req.params.token}`);
        if (id !== job.ownerId) return res.sendStatus(403);
        if (job.viewers.size >= 4) return res.sendStatus(429);
        res.setHeader('X-Accel-Buffering', 'no');
        res.setHeader('Cache-Control', 'private, no-store, no-transform');
        res.type('text/plain; charset=utf-8');
        res.write('Bismuth | CMD output | Read only | Refresh to reconnect (latest 64K characters)\n' + job.text);
        if (job.done) return res.end();
        job.viewers.add(res);
        const check = setInterval(() => { if (sessionUser(req) !== job.ownerId) res.end(); }, 15000);
        res.once('close', () => { clearInterval(check); job.viewers.delete(res); });
    });
    async function read(token) {
        if (!tokenPattern.test(token)) return null;
        if (jobs.has(token)) return jobs.get(token);
        try {
            const gallery = JSON.parse(await fs.readFile(fileFor(token), 'utf8'));
            // Retain galleries indefinitely, including those with legacy expiry timestamps.
            return gallery;
        } catch (err) {
            if (err.code !== 'ENOENT') console.warn('Could not read screenshot gallery:', err.code || err.message);
            return null;
        }
    }
    // Identity checks use fresh Discord OAuth, not an existing gallery session.
    const checks = new Map();
    module.exports.openIdentityCheck = ownerId => {
        if (!ownerId || checks.size >= 100 || !process.env.DISCORD_CLIENT_SECRET || !(process.env.DISCORD_CLIENT_ID || process.env.BOT_ID)) {
            throw new Error('Discord verification unavailable.');
        }
        const token = `verify-${randomBytes(24).toString('hex')}`;
        const expiresAt = Date.now() + 120_000;
        let resolve;
        const result = new Promise(done => { resolve = done; });
        const finish = status => {
            if (!checks.delete(token)) return;
            clearTimeout(timer);
            resolve(status);
        };
        const timer = setTimeout(() => finish('expired'), 120_000);
        timer.unref();
        checks.set(token, { ownerId, expiresAt, finish });
        return { url: `${origin}/verify/${token}?utm_source=bismuth-assistant`, result, cancel: () => finish('cancelled') };
    };
    // Discord authentication is separate from the admin UI's shared Basic login.
    app.get(['/page-screenshots-login/:token', '/verify/:token'], async (req, res) => {
        headers(res);
        if (req.path.startsWith('/verify/')) {
            const check = checks.get(req.params.token);
            if (!check || check.expiresAt <= Date.now()) return res.status(410).send('Verification link expired or already used.');
        } else if (!await read(req.params.token)) return res.sendStatus(404);
        const clientId = process.env.DISCORD_CLIENT_ID || process.env.BOT_ID;
        if (!clientId || !process.env.DISCORD_CLIENT_SECRET) {
            return res.status(503).send('Discord sign-in is not configured. Please contact the bot owner.');
        }
        for (const [key, value] of pending) if (value.expiresAt <= Date.now()) pending.delete(key);
        if (pending.size >= 1000) return res.sendStatus(429);
        const state = randomBytes(24).toString('hex');
        const verifier = randomBytes(32).toString('base64url');
        pending.set(state, { token: req.params.token, verifier, expiresAt: Date.now() + 10 * 60 * 1000 });
        res.cookie('__Host-gallery-state', state, { ...cookieOptions, maxAge: 10 * 60 * 1000 });
        const params = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri,
            response_type: 'code', scope: 'identify', state,
            code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' });
        res.redirect(`https://discord.com/oauth2/authorize?${params}`);
    });
    app.get('/page-screenshots-auth/callback', async (req, res) => {
        headers(res);
        const state = req.query.state;
        const login = typeof state === 'string' ? pending.get(state) : null;
        if (!login || login.expiresAt <= Date.now() || cookie(req, '__Host-gallery-state') !== state) {
            return res.status(400).send('Sign-in expired or invalid. Open the screenshot link again.');
        }
        pending.delete(state);
        res.clearCookie('__Host-gallery-state', cookieOptions);
        if (typeof req.query.code !== 'string') return res.status(400).send('Discord sign-in was cancelled.');
        try {
            const tokenResponse = await fetch('https://discord.com/api/v10/oauth2/token', {
                method: 'POST', signal: AbortSignal.timeout(15000),
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams({ client_id: process.env.DISCORD_CLIENT_ID || process.env.BOT_ID,
                    client_secret: process.env.DISCORD_CLIENT_SECRET, grant_type: 'authorization_code',
                    code: req.query.code, redirect_uri: redirectUri, code_verifier: login.verifier }),
            });
            if (!tokenResponse.ok) throw new Error('Discord token exchange failed');
            const credentials = await tokenResponse.json();
            const userResponse = await fetch('https://discord.com/api/v10/users/@me', {
                headers: { Authorization: `Bearer ${credentials.access_token}` }, signal: AbortSignal.timeout(15000),
            });
            if (!userResponse.ok) throw new Error('Discord identity lookup failed');
            const user = await userResponse.json();
            if (login.token.startsWith('verify-')) {
                const check = checks.get(login.token);
                if (!check || check.expiresAt <= Date.now()) return res.status(410).send('Verification link expired or already used.');
                if (user.id !== check.ownerId) return res.status(403).send('Wrong Discord account. Reopen the link with the account that requested verification.');
                check.finish('verified');
                return res.type('text/plain').send('Bismuth Assistant: Discord identity verified. You can close this tab and return to Discord.');
            }
            const gallery = await read(login.token);
            if (!gallery) return res.sendStatus(404);
            if (!gallery.ownerId || user.id !== gallery.ownerId) {
                return res.status(403).send('Only the Discord user who initiated this reply can view its screenshots.');
            }
            const sessionId = randomBytes(32).toString('hex');
            sessions.delete(cookie(req, '__Host-gallery-session'));
            sessions.set(sessionId, { userId: user.id, expiresAt: Date.now() + LIFETIME });
            res.cookie('__Host-gallery-session', sessionId, { ...cookieOptions, maxAge: LIFETIME });
            res.redirect(`/page-screenshots/${login.token}`);
        } catch (err) {
            console.warn('Screenshot gallery sign-in failed:', err.message);
            res.status(502).send('Discord sign-in failed. Open the screenshot link to try again.');
        }
    });
    app.get('/page-screenshots/:token', async (req, res) => {
        headers(res);
        const gallery = await read(req.params.token);
        if (!gallery) return res.status(404).send('Screenshot gallery not found or expired.');
        const userId = sessionUser(req);
        if (!userId) return res.redirect(`/page-screenshots-login/${req.params.token}`);
        if (!gallery.ownerId || gallery.ownerId !== userId) return res.sendStatus(403);
        const figures = gallery.screenshots.map((shot, index) => `<figure><figcaption>${index + 1}. ${escapeHtml(shot.description)}</figcaption><a href="/page-screenshots/${req.params.token}/${index}.jpg"><img loading="lazy" src="/page-screenshots/${req.params.token}/${index}.jpg" alt="${escapeHtml(shot.description)}"></a></figure>`).join('');
        res.type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Page screenshots · Bismuth Assistant</title><style>body{margin:0 auto;padding:32px 20px;max-width:1280px;background:#11141b;color:#eef0f6;font:16px system-ui}p{color:#b9c1d2}figure{margin:28px 0}figcaption{margin-bottom:10px}img{display:block;max-width:100%;height:auto;border:1px solid #384052;border-radius:10px}</style></head><body><h1>Page screenshots</h1><p>Latest ${gallery.screenshots.length} screenshots from this reply. This gallery has no automatic expiration. Only your Discord account can access this gallery.</p>${figures}</body></html>`);
    });
    app.get('/page-screenshots/:token/:image', async (req, res) => {
        headers(res);
        if (!/^[0-9]\.jpg$/.test(req.params.image)) return res.sendStatus(404);
        const gallery = await read(req.params.token);
        const userId = sessionUser(req);
        if (!userId) return res.sendStatus(401);
        if (!gallery?.ownerId || gallery.ownerId !== userId) return res.sendStatus(403);
        const shot = gallery?.screenshots[Number(req.params.image.split('.')[0])];
        if (!shot) return res.sendStatus(404);
        res.type('jpeg').send(Buffer.from(shot.data, 'base64'));
    });
    async function cleanup() {
        for (const map of [pending, sessions]) {
            for (const [key, value] of map) if (value.expiresAt <= Date.now()) map.delete(key);
        }
        try {
            for (const name of await fs.readdir(directory)) {
                const token = name.replace(/\.json$/, '');
                if (name === `${token}.json` && tokenPattern.test(token)) await read(token);
            }
        } catch (err) {
            if (err.code !== 'ENOENT') console.warn('Gallery cleanup failed:', err.code || err.message);
        }
    }
    void cleanup();
    const timer = setInterval(() => { void cleanup(); }, 60 * 60 * 1000);
    timer.unref();
    return {
        async publish(screenshots, ownerId) {
            if (!screenshots.length) return null;
            if (!/^\d+$/.test(ownerId)) throw new Error('Gallery requires the initiating Discord user ID');
            const token = randomBytes(24).toString('hex');
            const gallery = { ownerId, screenshots: screenshots.slice(-10).map(shot => ({
                description: shot.description, data: shot.attachment.toString('base64'),
            })) };
            await fs.mkdir(directory, { recursive: true });
            await fs.writeFile(fileFor(token), JSON.stringify(gallery), { flag: 'wx', mode: 0o600 });
            return `https://assistant.bismuthrr.net/page-screenshots/${token}`;
        },
    };
};
