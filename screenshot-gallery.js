const fs = require('node:fs/promises');
const path = require('node:path');
const { randomBytes } = require('node:crypto');

const LIFETIME = 24 * 60 * 60 * 1000;
const escapeHtml = value => String(value).replace(/[&<>"']/g, char =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

module.exports = function createScreenshotGallery(app, directory) {
    const tokenPattern = /^[a-f0-9]{48}$/;
    const fileFor = token => path.join(directory, `${token}.json`);
    const headers = res => {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'");
    };
    async function read(token) {
        if (!tokenPattern.test(token)) return null;
        try {
            const gallery = JSON.parse(await fs.readFile(fileFor(token), 'utf8'));
            if (gallery.expiresAt <= Date.now()) {
                await fs.unlink(fileFor(token));
                return null;
            }
            return gallery;
        } catch (err) {
            if (err.code !== 'ENOENT') console.warn('Could not read screenshot gallery:', err.code || err.message);
            return null;
        }
    }
    // These capability URLs expose only their gallery, not the protected admin UI.
    app.get('/page-screenshots/:token', async (req, res) => {
        headers(res);
        const gallery = await read(req.params.token);
        if (!gallery) return res.status(404).send('Screenshot gallery not found or expired.');
        const figures = gallery.screenshots.map((shot, index) => `<figure><figcaption>${index + 1}. ${escapeHtml(shot.description)}</figcaption><a href="/page-screenshots/${req.params.token}/${index}.jpg"><img loading="lazy" src="/page-screenshots/${req.params.token}/${index}.jpg" alt="${escapeHtml(shot.description)}"></a></figure>`).join('');
        res.type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Page screenshots · Bismuth Assistant</title><style>body{margin:0 auto;padding:32px 20px;max-width:1280px;background:#11141b;color:#eef0f6;font:16px system-ui}p{color:#b9c1d2}figure{margin:28px 0}figcaption{margin-bottom:10px}img{display:block;max-width:100%;height:auto;border:1px solid #384052;border-radius:10px}</style></head><body><h1>Page screenshots</h1><p>Latest ${gallery.screenshots.length} screenshots from this reply. This link expires ${escapeHtml(new Date(gallery.expiresAt).toISOString())}. Anyone with this link can view these screenshots.</p>${figures}</body></html>`);
    });
    app.get('/page-screenshots/:token/:image', async (req, res) => {
        headers(res);
        if (!/^[0-9]\.jpg$/.test(req.params.image)) return res.sendStatus(404);
        const gallery = await read(req.params.token);
        const shot = gallery?.screenshots[Number(req.params.image.split('.')[0])];
        if (!shot) return res.sendStatus(404);
        res.type('jpeg').send(Buffer.from(shot.data, 'base64'));
    });
    async function cleanup() {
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
        async publish(screenshots) {
            if (!screenshots.length) return null;
            const token = randomBytes(24).toString('hex');
            const gallery = { expiresAt: Date.now() + LIFETIME, screenshots: screenshots.slice(-10).map(shot => ({
                description: shot.description, data: shot.attachment.toString('base64'),
            })) };
            await fs.mkdir(directory, { recursive: true });
            await fs.writeFile(fileFor(token), JSON.stringify(gallery), { flag: 'wx', mode: 0o600 });
            return `https://assistant.bismuthrr.net/page-screenshots/${token}`;
        },
    };
};
