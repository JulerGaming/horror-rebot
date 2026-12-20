'use strict';
const { randomBytes, createHash } = require('node:crypto');
const origin = 'https://assistant.bismuthrr.net';
const callback = '/bismuth-account/callback';
const cookie = '__Host-bismuth-check';
const flags = { secure: true, httpOnly: true, sameSite: 'lax', path: '/' };
const nonce = () => randomBytes(32).toString('base64url');

// Public S256 client; configure one read-only account scope and a current-account
// URL returning the verified linked Discord snowflake as a string in discordId.
module.exports = function installBismuthCheck(app) {
    const { BISMUTH_OAUTH_CLIENT_ID: client_id, BISMUTH_ACCOUNT_SCOPE: scope,
        BISMUTH_AUTHORIZE_URL: authorize, BISMUTH_TOKEN_URL: token, BISMUTH_ACCOUNT_URL: me } = process.env;
    const ready = !!client_id && !!scope && /^[\w.:-]+$/.test(scope) && scope !== 'offline_access' &&
        [authorize, token, me].every(url => /^https:\/\/(?:[a-z0-9-]+\.)*bismuthrr\.net\/[\w./-]+$/.test(url));
    const starts = new Map(), pending = new Map(), active = new Set();
    const redirect_uri = origin + callback;
    function begin(owner) {
        if (!ready || !owner || active.has(owner) || active.size >= 50) return null;
        const id = nonce(), state = nonce(), browser = nonce(), verifier = nonce();
        const expires = Date.now() + 120000, abort = new AbortController();
        let resolve;
        const result = new Promise(done => { resolve = done; });
        function finish(status) {
            if (abort.signal.aborted) return;
            abort.abort(); clearTimeout(timer);
            starts.delete(id); pending.delete(state); active.delete(owner);
            resolve(Date.now() >= expires ? 'expired' : status);
        }
        const timer = setTimeout(() => finish('expired'), 120000);
        timer.unref();
        active.add(owner);
        starts.set(id, { owner, state, browser, verifier, expires, finish, signal: abort.signal });
        return { url: `${origin}/bismuth-account/start/${id}?utm_source=bismuth-assistant`, result, cancel: () => finish('cancelled') };
    }
    function headers(res) {
        res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
            'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'" }).type('text/plain');
    }
    app.get('/bismuth-account/start/:id', (req, res) => {
        headers(res);
        const t = starts.get(req.params.id);
        if (req.method !== 'GET' || !t || t.expires <= Date.now()) return res.status(410).send('Link expired or already used.');
        starts.delete(req.params.id);
        pending.set(t.state, t);
        res.cookie(cookie, t.browser, { ...flags, maxAge: t.expires - Date.now() });
        const params = new URLSearchParams({ client_id, scope, redirect_uri, state: t.state, response_type: 'code',
            code_challenge_method: 'S256', code_challenge: createHash('sha256').update(t.verifier).digest('base64url') });
        res.redirect(`${authorize}?${params}`);
    });
    app.get(callback, async (req, res) => {
        headers(res);
        const { state, code } = req.query;
        const t = pending.get(state);
        if (req.method !== 'GET' || !t || t.expires <= Date.now() || !(req.headers.cookie || '').split(/;\s*/).includes(`${cookie}=${t.browser}`))
            return res.status(400).send('Invalid or expired request.');
        pending.delete(state);
        res.clearCookie(cookie, flags);
        if (req.query.error || typeof code !== 'string' || !code) {
            t.finish('cancelled');
            return res.status(400).send('Authorization cancelled.');
        }
        try {
            const options = { redirect: 'error', signal: AbortSignal.any([t.signal, AbortSignal.timeout(15000)]) };
            const exchange = await fetch(token, { ...options, method: 'POST', headers: { Accept: 'application/json' },
                body: new URLSearchParams({ client_id, redirect_uri, code, code_verifier: t.verifier, grant_type: 'authorization_code' }) });
            if (!exchange.ok) throw new Error();
            const grant = await exchange.json();
            if (typeof grant.access_token !== 'string' || !grant.access_token || !/^bearer$/i.test(grant.token_type) ||
                (grant.scope !== undefined && grant.scope !== scope) || grant.refresh_token) throw new Error();
            const response = await fetch(me, { ...options, headers: { Authorization: `Bearer ${grant.access_token}`, Accept: 'application/json' } });
            if (!response.ok) throw new Error();
            const linked = (await response.json()).discordId === t.owner;
            if (t.signal.aborted || t.expires <= Date.now()) return res.status(410).send('Request closed.');
            t.finish(linked ? 'linked' : 'not_linked');
            res.status(linked ? 200 : 403).send(linked ? 'Account link verified. Return to Discord.' : 'No matching Discord link.');
        } catch {
            t.finish('check_failed');
            res.status(502).send('Bismuth account check failed.');
        }
    });
    return { ready, begin };
};
