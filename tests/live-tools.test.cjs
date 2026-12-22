const test = require('node:test');
const assert = require('node:assert/strict');
const { createLiveTools, toolOutput, liveInstructions } = require('../live-tools');

function setup(executeTool, options = {}) {
    const sent = [], errors = [], busy = [];
    const bridge = createLiveTools({ send: e => sent.push(e), executeTool, onError: e => errors.push(e), onBusy: b => busy.push(b), ...options });
    const event = e => bridge.handle({ type: 'response.event', delegation_id: 'd1', event: e });
    event({ type: 'response.created', response: { id: 'r1' } });
    const call = (id, args = '{}') => event({ type: 'response.output_item.done', item: { type: 'function_call', call_id: id, name: 'test', arguments: args } });
    const complete = () => event({ type: 'response.completed', response: { id: 'r1', output: [] } });
    return { bridge, sent, errors, busy, event, call, complete };
}

test('all tool results are returned in order before continuation, including failures and images', async () => {
    const image = [{ type: 'input_image', image_url: 'data:image/png;base64,AAAA', detail: 'auto' }];
    let count = 0;
    const t = setup(async () => { if (++count === 1) throw new Error('Denied'); return image; });
    t.call('a'); t.call('b'); t.call('bad', '{');
    t.complete(); t.complete();
    await t.bridge.idle();
    assert.equal(count, 2);
    assert.equal(t.sent.length, 4);
    assert.equal(JSON.parse(t.sent[0].item.output).error, 'Denied');
    assert.deepEqual(t.sent[1].item.output, image);
    assert.equal(JSON.parse(t.sent[2].item.output).ok, false);
    assert.equal(t.sent[3].type, 'response.create');
    assert.deepEqual(t.errors, []);
});

test('cancellation suppresses late results and prevents queued calls from executing', async () => {
    let closed = false, release, count = 0;
    const t = setup(async () => { count++; await new Promise(resolve => { release = resolve; }); return 'done'; }, { isClosed: () => closed });
    t.call('a'); t.call('b'); t.complete();
    await new Promise(resolve => setImmediate(resolve));
    closed = true; release();
    await t.bridge.idle();
    assert.equal(count, 1);
    assert.deepEqual(t.sent, []);
});

test('tool budget stops execution and backend failures are reported', async () => {
    let count = 0;
    const t = setup(async () => { count++; return 'done'; }, { maxCalls: 1 });
    t.call('a'); t.call('b'); t.complete();
    await t.bridge.idle();
    assert.equal(count, 1);
    assert.match(t.errors[0].message, /limit/);
    assert.ok(!t.sent.some(e => e.type === 'response.create'));
    t.event({ type: 'response.failed', response: { error: { message: 'Failed' } } });
    assert.equal(t.errors[1].message, 'Failed');
});

test('image tool results stay structured while ordinary arrays remain JSON', () => {
    const image = [{ type: 'input_image', image_url: 'https://example.test/image.png', detail: 'auto' }];
    assert.equal(toolOutput('generateImage', {}, image), image);
    assert.equal(toolOutput('view_webpage', { action: 'screenshot' }, image), image);
    assert.equal(toolOutput('list_skills', {}, [1, 2]), '[1,2]');
    assert.equal(toolOutput('test', {}, undefined), '');
});

test('the voice prompt names actual backend capabilities and distinguishes them from skills', () => {
    const instructions = liveInstructions('Shared prompt', [
        { type: 'function', name: 'view_webpage', description: 'Browse pages' },
        { type: 'function', name: 'generateImage', description: 'Generate images' },
    ]);
    assert.ok(instructions.startsWith('Shared prompt'));
    assert.match(instructions, /- view_webpage: Browse pages/);
    assert.match(instructions, /- generateImage: Generate images/);
    assert.match(instructions, /not saved custom skills/);
    assert.match(instructions, /Delegate to the backend/);
    assert.ok(!liveInstructions('Shared prompt', []).includes('- generateImage:'));
});

test('the real chat setup supplies the live prompt, owner-bound tools and group restrictions', async () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const vm = require('node:vm');
    const source = fs.readFileSync(path.join(__dirname, '../index.js'), 'utf8');
    const fn = source.slice(source.indexOf('async function runChatGptReply('), source.indexOf('client.on("guildMemberUpdate"'));
    const memory = new Map([['channel:channel', [{ role: 'user', content: 'Existing history' }]]]);
    const launches = [], downloads = [];
    let quotaCount = 5, generations = 0, moderations = 0, watermarks = 0, quotaReads = 0;
    class FakeOpenAI {
        constructor() {
            this.images = {
                generate: async () => {
                    generations++;
                    return { data: [{ b64_json: Buffer.from('generated image').toString('base64') }] };
                },
                edit: async () => {
                    generations++;
                    return { data: [{ b64_json: Buffer.from('generated image').toString('base64') }] };
                },
            };
            this.moderations = { create: async () => {
                moderations++;
                return { results: [{ flagged: false }] };
            } };
        }
    }
    const sandbox = {
        process: { env: {} },
        console: { log() {}, warn() {} },
        configl: { chatgptintegration: { enabled: true, prompt: 'Shared configured prompt' } },
        BOT_DISPLAY_NAME: 'Bismuth', client: { user: { id: 'bot' } },
        CODE_EDIT_OWNER_ID: '804839205309382676',
        chatMemory: memory,         OpenAI: FakeOpenAI,
        Buffer,
        randomUUID: () => 'image-id',
        readModelChoice() {}, readReasoningEffort() {},
        skillTools: [{ type: 'function', name: 'list_skills' }],
        skillHandlers: owner => ({ list_skills: () => [{ owner }] }),
        ...require('../native-renderer'),
        package: { name: 'test-bot' },
        __dirname: path.dirname(__dirname), path,
        fs: {
            mkdirSync() {}, existsSync: () => true,
            readFileSync: () => {
                quotaReads++;
                return JSON.stringify({ day: new Date().toISOString().slice(0, 10), count: quotaCount });
            },
            writeFileSync() {}, renameSync() {},
        },
        puppeteer: { launch: async options => {
            launches.push(options);
            return {
                connected: true, close: async () => {},
                defaultBrowserContext: () => ({ setDownloadBehavior: async value => downloads.push(value) }),
                newPage: async () => ({
                    isClosed: () => false, setDefaultTimeout() {}, setDefaultNavigationTimeout() {},
                    bringToFront: async () => { throw new Error('Mock page reached'); },
                }),
            };
        } },
        require: name => {
            if (name === 'openai') return { toFile() {} };
            if (name === './photo-tools.js') return { watermarkAIImage: async image => {
                watermarks++;
                return Buffer.from(image, 'base64');
            } };
            assert.equal(name, './live-tools'); return { toolOutput };
        },
    };
    const run = vm.runInNewContext(fn + '\nrunChatGptReply;', sandbox);
    const controller = new AbortController();
    function message() {
        return {
            author: { id: '123', bot: false }, content: 'Live voice call', channelId: 'channel',
            guild: { members: { fetch: async () => ({}) } }, channel: { id: 'channel' },
            mentions: { has: () => false }, attachments: new Map(), toJSON: () => ({}),
            voiceSignal: controller.signal,
            reply: async () => ({ edit: async () => {} }),
        };
    }
    const individual = await run(message(), { prepareLiveTools: true });
    assert.ok(individual.instructions.startsWith('Shared configured prompt'));
    assert.ok(individual.instructions.includes('Custom skills'));
    assert.ok(individual.tools.some(tool => tool.name === 'generateImage'));
    assert.ok(!individual.tools.some(tool => tool.name === 'end_call'));
    assert.deepEqual(JSON.parse(await individual.executeTool('list_skills', {})), [{ owner: '123' }]);
    const group = await run(message(), { prepareLiveTools: true, groupCall: true });
    assert.equal(group.instructions, individual.instructions);
    assert.ok(group.tools.some(tool => tool.name === 'list_skills'));
    assert.ok(!group.tools.some(tool => tool.name === 'ban_member'));
    assert.ok(group.tools.some(tool => tool.name === 'view_webpage'));
    assert.ok(group.tools.some(tool => tool.name === 'generateImage'));
    for (const context of [individual, group]) {
        assert.ok(context.tools.some(tool => tool.name === 'render_canvas'));
        assert.ok(context.tools.some(tool => tool.name === 'render_sound'));
        const deliveries = [];
        // The real handler and existing live attachment delivery run together below.
        const renderMessage = message();
        renderMessage.reply = async payload => { deliveries.push(payload); return { edit: async () => {} }; };
        const renderContext = await run(renderMessage, { prepareLiveTools: true, groupCall: context === group });
        const result = JSON.parse(await renderContext.executeTool('render_sound', {
            name: 'beep', spec_json: '{"duration":0.1,"notes":[{"duration":0.1}]}',
        }));
        assert.equal(result.ok, true);
        assert.equal(deliveries.find(payload => payload.files)?.files[0].name, 'beep.wav');
        await renderContext.close();
    }
    assert.deepEqual(JSON.parse(await group.executeTool('list_skills', {})), [{ owner: '123' }]);
    await assert.rejects(group.executeTool('ban_member', {}), /unavailable/);
    await assert.rejects(group.executeTool('view_webpage', { action: 'read' }), /Mock page reached/);
    assert.equal(launches.length, 1);
    assert.equal(launches[0].userDataDir, undefined);
    assert.equal(downloads[0].policy, 'deny');
    const ownerMessage = message();
    ownerMessage.author.id = '804839205309382676';
    const ownerGroup = await run(ownerMessage, { prepareLiveTools: true, groupCall: true });
    const imageArgs = { prompt: 'A cat', referenceUrls: [], referenceImageBufs: [], size: { x: 1024, y: 1024 } };
    const quotaReadsBeforeOwner = quotaReads;
    const ownerImage = await ownerGroup.executeTool('generateImage', imageArgs);
    assert.equal(generations, 1);
    assert.equal(quotaReads, quotaReadsBeforeOwner);
    assert.equal(moderations, 0);
    assert.equal(watermarks, 0);
    assert.ok(Array.isArray(ownerImage));
    assert.match(await group.executeTool('generateImage', imageArgs), /Daily image limit reached/);
    assert.equal(generations, 1);
    quotaCount = 0;
    const friendImage = await group.executeTool('generateImage', imageArgs);
    assert.ok(Array.isArray(friendImage));
    assert.equal(generations, 2);
    assert.equal(moderations, 1);
    assert.equal(watermarks, 1);
    await ownerGroup.close();
    assert.deepEqual(JSON.parse(await group.executeTool('package', {})), { name: 'test-bot' });
    assert.deepEqual(memory.get('channel:channel'), [{ role: 'user', content: 'Existing history' }]);
    controller.abort();
    await assert.rejects(individual.executeTool('package', {}), /abort/i);
    await individual.close(); await group.close();
});
