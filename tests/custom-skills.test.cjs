const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSkillStore, skillTools, skillHandlers } = require('../custom-skills');

function setup(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'custom-skills-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    return { root, store: createSkillStore(root) };
}

test('instruction skills persist, edit and remain scoped to the executing user', async t => {
    const { root, store } = setup(t);
    store.create('123', 'writing', 'instructions', 'Use short sentences.');
    assert.deepEqual(store.list('456'), []);
    assert.throws(() => store.read('456', 'writing'), /ENOENT/);
    assert.throws(() => store.create('123', 'writing', 'instructions', 'Overwrite'), /EEXIST/);
    store.edit('123', 'writing', 'instructions.md', 'Use clear sentences.');
    const loaded = await createSkillStore(root).load('123', 'writing');
    assert.deepEqual(loaded, { id: 'writing', owner: '123', type: 'instructions', instructions: 'Use clear sentences.' });
    assert.deepEqual(await store.use('123', 'writing', '', null), loaded);
});

test('code loads multiple files, shared skill exports, metadata and fresh edits', async t => {
    const { store } = setup(t);
    store.create('123', 'math', 'code', `const helper = require('./lib/helper'); require('./extra'); skill.exports.double = x => ({ value: helper(x), id: skill.id, owner: skill.owner });`);
    store.edit('123', 'math', 'lib/helper.js', 'module.exports = x => x * 2;');
    store.edit('123', 'math', 'extra.js', 'skill.exports.greet = x => "Hello " + x;');
    assert.deepEqual((await store.load('123', 'math')).exports, ['greet', 'double']);
    const loaded = await store.loadCodeSkill('123', 'math');
    assert.deepEqual(await loaded.exports.double(4), { value: 8, id: 'math', owner: '123' });
    store.edit('123', 'math', 'lib/helper.js', 'module.exports = x => x * 3;');
    assert.equal((await store.use('123', 'math', 'double', 4)).result.value, 12);
    await assert.rejects(store.use('123', 'math', 'toString', null), /Unknown skill export/);
});

test('renaming preserves helper files and ownership and updates code metadata', async t => {
    const { store } = setup(t);
    store.create('123', 'old', 'code', 'require("./lib/helper"); skill.exports.name = () => skill.id;');
    store.edit('123', 'old', 'lib/helper.js', 'skill.exports.value = () => 7;');
    const files = store.read('123', 'old').files;
    assert.deepEqual(store.edit('123', 'old', null, null, 'renamed'), {
        id: 'renamed', owner: '123', file: null, saved: true, previousId: 'old',
    });
    assert.throws(() => store.read('123', 'old'), /ENOENT/);
    assert.deepEqual(store.read('123', 'renamed').files, files);
    assert.equal((await store.use('123', 'renamed', 'name', null)).result, 'renamed');
    assert.equal((await store.use('123', 'renamed', 'value', null)).result, 7);
    assert.throws(() => store.read('456', 'renamed'), /ENOENT/);
});

test('deleting a skill removes only that sender’s matching skill', async t => {
    const { root, store } = setup(t);
    store.create('123', 'writing', 'code', 'skill.exports.run = () => "123";');
    store.edit('123', 'writing', 'helper.js', 'module.exports = true;');
    store.create('456', 'writing', 'instructions', 'Keep this skill.');

    assert.deepEqual(store.deleteSkill('123', 'writing'), { id: 'writing', owner: '123', deleted: true });
    assert.equal(fs.existsSync(path.join(root, '123', 'writing')), false);
    assert.equal((await store.load('456', 'writing')).instructions, 'Keep this skill.');
    assert.throws(() => store.deleteSkill('123', 'writing'), /ENOENT/);
    assert.throws(() => store.deleteSkill('123', '../456/writing'), /Invalid skill ID/);
});

test('instruction rename can include an edit and rejects collisions and invalid changes before writing', async t => {
    const { store } = setup(t);
    store.create('123', 'old', 'instructions', 'Original');
    store.create('123', 'taken', 'instructions', 'Keep me');
    for (const name of ['taken', '../456/escape', 'CON', '']) {
        assert.throws(() => store.edit('123', 'old', 'instructions.md', 'Changed', name));
        assert.equal((await store.load('123', 'old')).instructions, 'Original');
    }
    assert.throws(() => store.edit('123', 'old', '../escape.md', 'Changed', 'new'));
    assert.throws(() => store.edit('123', 'old', null, 'Changed', 'new'), /together/);
    assert.throws(() => store.edit('123', 'old', null, null), /file edit/);
    assert.equal((await store.load('123', 'taken')).instructions, 'Keep me');
    store.edit('123', 'old', 'instructions.md', 'Changed', 'new');
    assert.equal((await store.load('123', 'new')).instructions, 'Changed');
    assert.throws(() => store.read('123', 'old'), /ENOENT/);
    store.edit('123', 'new', 'instructions.md', 'File edit', null);
    assert.equal((await store.load('123', 'new')).instructions, 'File edit');
});

test('paths, links, required entry points and storage limits are enforced', async t => {
    const { root, store } = setup(t);
    for (const id of ['../456', '/tmp', 'a\\b', 'CON', 'a.b', '']) assert.throws(() => store.create('123', id, 'code', 'skill.exports = {};'));
    assert.throws(() => store.list('../123'));
    store.create('123', 'safe', 'code', 'skill.exports = {};');
    for (const file of ['../other.js', '/main.js', 'a\\b.js', 'x/../../a.js', 'main.js:stream', 'CON.js']) assert.throws(() => store.edit('123', 'safe', file, ''));
    assert.throws(() => store.edit('123', 'safe', 'large.js', 'x'.repeat(65537)), /64 KiB/);
    fs.mkdirSync(path.join(root, '123', 'missing'));
    assert.throws(() => store.read('123', 'missing'), /requires main.js/);
    fs.symlinkSync(path.join(root, '123', 'safe'), path.join(root, '123', 'linked'), 'junction');
    assert.throws(() => store.read('123', 'linked'), /symlinks/);
});

test('sandbox cannot access host capabilities or import outside the skill', async t => {
    const { store } = setup(t);
    store.create('123', 'probe', 'code', `skill.exports.run = () => [typeof process, typeof Buffer, typeof fetch, typeof global, ({}).constructor.constructor('return typeof process')()];`);
    assert.deepEqual((await store.use('123', 'probe', 'run', null)).result, Array(5).fill('undefined'));
    for (const request of ['node:fs', 'fs', '../other/main.js', '/etc/passwd']) {
        store.edit('123', 'probe', 'main.js', `require(${JSON.stringify(request)});`);
        await assert.rejects(store.load('123', 'probe'), /relative|escapes/);
    }
});

test('timeouts, thrown errors, invalid results and promises do not break later runs', async t => {
    const { store } = setup(t);
    store.create('123', 'limits', 'code', 'while (true) {}');
    await assert.rejects(store.load('123', 'limits'), /interrupted/);
    for (const [body, pattern] of [
        ['while (true) {}', /interrupted/],
        ['throw new Error("broken")', /broken/],
        ['return "x".repeat(65537)', /output exceeds/],
        ['return "é".repeat(40000)', /output exceeds/],
        ['return new Array(10000000).fill(1)', /memory/],
        ['return Promise.resolve(1)', /synchronously/],
        ['const x = {}; x.self = x; return x', /circular/],
    ]) {
        store.edit('123', 'limits', 'main.js', `skill.exports.run = () => { ${body} };`);
        await assert.rejects(store.use('123', 'limits', 'run', null), pattern);
    }
    store.edit('123', 'limits', 'main.js', 'skill.exports.run = () => 42;');
    await assert.rejects(store.use('123', 'limits', 'run', 'é'.repeat(40000)), /input exceeds/);
    assert.equal((await store.use('123', 'limits', 'run', null)).result, 42);
});

test('every skill tool has a handler and never accepts an owner argument', () => {
    const handlers = skillHandlers('123');
    for (const tool of skillTools) {
        assert.equal(typeof handlers[tool.name], 'function');
        assert.equal(tool.parameters.additionalProperties, false);
        assert.equal('owner' in tool.parameters.properties, false);
    }
    assert.ok(skillTools.some(tool => tool.name === 'delete_skill'));
    assert.equal(typeof handlers.delete_skill, 'function');
    const source = fs.readFileSync(path.join(__dirname, '../index.js'), 'utf8');
    assert.match(source, /\.\.\.skillHandlers\(message.author.id\)/);
    assert.match(source, /\.\.\.skillTools/);
    assert.match(source, /'sandbox', 'skills'/);
});
