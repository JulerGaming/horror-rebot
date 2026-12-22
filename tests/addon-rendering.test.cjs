const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { crc32 } = require('node:zlib');
const { renderCanvas, renderSound } = require('../native-renderer');

function setup() {
    const filename = path.join(__dirname, '../index.js');
    const source = fs.readFileSync(filename, 'utf8');
    const start = source.indexOf('    serverFunctionHandlers.build_addon_zip =');
    const end = source.indexOf('\n    const tools = [', start);
    assert.ok(start >= 0 && end > start);
    const files = [], serverFunctionHandlers = {};
    vm.runInNewContext(source.slice(start, end), {
        files, serverFunctionHandlers, Buffer, require: createRequire(filename),
    });
    return { files, build: serverFunctionHandlers.build_addon_zip };
}
function unpack(zip) {
    const entries = new Map();
    let offset = 0;
    while (zip.readUInt32LE(offset) === 0x04034b50) {
        assert.equal(zip.readUInt16LE(offset + 8), 0); // STORE
        const size = zip.readUInt32LE(offset + 18);
        const nameLength = zip.readUInt16LE(offset + 26);
        const dataStart = offset + 30 + nameLength + zip.readUInt16LE(offset + 28);
        const bytes = zip.subarray(dataStart, dataStart + size);
        assert.equal(crc32(bytes), zip.readUInt32LE(offset + 14));
        entries.set(zip.toString('utf8', offset + 30, offset + 30 + nameLength), bytes);
        offset = dataStart + size;
    }
    assert.equal(zip.readUInt32LE(offset), 0x02014b50);
    assert.equal(zip.readUInt32LE(zip.length - 22), 0x06054b50);
    return entries;
}
test('actual ZIP handler packages generated media, raw base64 and cached presets', async () => {
    const { files, build } = setup();
    const canvas = { width: 16, height: 16, shapes: [] };
    const sound = { duration: 0.1, notes: [{ duration: 0.1 }] };
    const png = renderCanvas(canvas), wav = renderSound(sound);
    const status = await build({ folder: 'addon', entries: [
        { name: 'sprite.png', data: '@canvas:' + JSON.stringify(canvas) },
        { name: 'custom.wav', data: '@sound:' + JSON.stringify(sound) },
        { name: 'raw.png', data: png.toString('base64') },
        { name: 'raw.wav', data: wav.toString('base64') },
        { name: 'chase.wav', data: '@chase' },
        { name: 'kill.wav', data: '@kill' },
        { name: 'kill_copy.wav', data: '@kill' },
    ] });
    assert.match(status, /^Queued/);
    assert.equal(files.length, 1);
    const entries = unpack(files[0].attachment);
    assert.equal(entries.size, 7);
    assert.deepEqual(entries.get('addon/sprite.png'), png);
    assert.deepEqual(entries.get('addon/raw.png'), png);
    assert.deepEqual(entries.get('addon/custom.wav'), wav);
    assert.deepEqual(entries.get('addon/raw.wav'), wav);
    assert.equal(entries.get('addon/chase.wav').length, 44 + 22050 * 6 * 2);
    assert.equal(entries.get('addon/kill.wav').length, 44 + 22050 * 2);
    assert.deepEqual(entries.get('addon/kill_copy.wav'), entries.get('addon/kill.wav'));
});
test('invalid render specs and encodings never queue partial archives', async () => {
    for (const [name, data] of [
        ['sprite.png', '@canvas:{'], ['sprite.png', '@canvas:null'],
        ['sprite.png', '@canvas:' + ' '.repeat(65537)],
        ['sprite.png', '@canvas:{"width":999999,"height":1,"shapes":[]}'],
        ['sound.wav', '@sound:{"duration":31,"notes":[]}'],
        ['sprite.png', '@grin'], ['sprite.png', 'invalid'], ['sound.wav', 'invalid'],
    ]) {
        const { files, build } = setup();
        const status = await build({ folder: 'addon', entries: [
            { name: 'valid.txt', data: 'Already processed' }, { name, data },
        ] });
        assert.doesNotMatch(status, /^Queued/);
        assert.equal(files.length, 0);
    }
});
