const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

test('gallery requires initiator login for HTML and images, with state and expiry checks', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bismuth-gallery-test-'));
    const routes = new Map();
    let identity = '12345';
    let fetchCalls = 0;
    const source = await fs.readFile(path.join(__dirname, '..', 'screenshot-gallery.js'), 'utf8');
    const sandbox = { module: { exports: {} }, require, Buffer, URLSearchParams, AbortSignal, console,
        setInterval: () => ({ unref() {} }),
        process: { env: { DISCORD_CLIENT_ID: 'test-client', DISCORD_CLIENT_SECRET: 'test-secret' } },
        fetch: async url => {
            fetchCalls++;
            return { ok: true, json: async () => url.endsWith('/token') ? { access_token: 'test-access' } : { id: identity } };
        },
    };
    vm.runInNewContext(source, sandbox);
    const gallery = sandbox.module.exports({ get(route, handler) { routes.set(route, handler); } }, directory);
    async function request(route, { params = {}, query = {}, cookies = {} } = {}) {
        const result = { status: 200, headers: {}, cookies: {} };
        const res = {
            setHeader(key, value) { result.headers[key] = value; },
            status(code) { result.status = code; return this; },
            send(body) { result.body = body; return this; },
            sendStatus(code) { result.status = code; return this; },
            type(value) { result.type = value; return this; },
            cookie(key, value, options) { result.cookies[key] = value; assert(options.secure && options.httpOnly); },
            clearCookie() {}, redirect(url) { result.status = 302; result.location = url; },
        };
        await routes.get(route)({ params, query, headers: { cookie: Object.entries(cookies).map(([k,v]) => `${k}=${v}`).join('; ') } }, res);
        return result;
    }
    async function login(token) {
        const start = await request('/page-screenshots-login/:token', { params: { token } });
        const state = new URL(start.location).searchParams.get('state');
        assert(new URL(start.location).searchParams.get('code_challenge'));
        const end = await request('/page-screenshots-auth/callback', { query: { state, code: 'test-code' }, cookies: start.cookies });
        return { start, state, end };
    }
    try {
        assert.equal(await gallery.publish([], '12345'), null);
        const url = await gallery.publish([{ attachment: Buffer.from('jpeg-data'), description: '<script>unsafe</script>' }], '12345');
        const token = url.split('/').pop();
        assert(url.startsWith('https://assistant.bismuthrr.net/'));
        let response = await request('/page-screenshots/:token', { params: { token } });
        assert.equal(response.location, `/page-screenshots-login/${token}`);
        response = await request('/page-screenshots/:token/:image', { params: { token, image: '0.jpg' } });
        assert.equal(response.status, 401);
        response = await request('/page-screenshots-auth/callback', { query: { state: 'forged', code: 'fake' } });
        assert.equal(response.status, 400); assert.equal(fetchCalls, 0);
        const owner = await login(token);
        assert.equal(owner.end.status, 302);
        response = await request('/page-screenshots-auth/callback', { query: { state: owner.state, code: 'replay' }, cookies: owner.start.cookies });
        assert.equal(response.status, 400);
        response = await request('/page-screenshots/:token', { params: { token }, cookies: owner.end.cookies });
        assert.equal(response.status, 200); assert.match(response.body, /&lt;script&gt;/); assert.equal(response.headers['Cache-Control'], 'no-store');
        response = await request('/page-screenshots/:token/:image', { params: { token, image: '0.jpg' }, cookies: owner.end.cookies });
        assert.equal(response.body.toString(), 'jpeg-data');
        identity = '67890';
        assert.equal((await login(token)).end.status, 403);
        const otherUrl = await gallery.publish([{ attachment: Buffer.from('other'), description: 'Other user' }], identity);
        const otherToken = otherUrl.split('/').pop();
        const other = await login(otherToken);
        for (const route of ['/page-screenshots/:token', '/page-screenshots/:token/:image']) {
            response = await request(route, { params: { token, image: '0.jpg' }, cookies: other.end.cookies });
            assert.equal(response.status, 403);
        }
        const saved = JSON.parse(await fs.readFile(path.join(directory, `${token}.json`), 'utf8'));
        saved.expiresAt = 0;
        await fs.writeFile(path.join(directory, `${token}.json`), JSON.stringify(saved));
        response = await request('/page-screenshots/:token', { params: { token }, cookies: owner.end.cookies });
        assert.equal(response.status, 404);
        sandbox.process.env.DISCORD_CLIENT_SECRET = '';
        response = await request('/page-screenshots-login/:token', { params: { token: otherToken } });
        assert.equal(response.status, 503);
    } finally {
        for (const name of await fs.readdir(directory)) await fs.unlink(path.join(directory, name));
        await fs.rmdir(directory);
    }
});
