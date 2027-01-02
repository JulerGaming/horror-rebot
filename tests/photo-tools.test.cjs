const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const exec = promisify(execFile);
const ffmpeg = require('ffmpeg-static');
const { watermarkAIVideo } = require('../photo-tools');

async function run(args) {
    return exec(ffmpeg, ['-hide_banner', '-loglevel', 'error', ...args], {
        encoding: 'buffer', timeout: 30000, maxBuffer: 16 * 1024 * 1024,
    });
}

for (const withAudio of [true, false]) {
    test(`watermarks a full position cycle ${withAudio ? 'with' : 'without'} audio`, { timeout: 60000 }, async () => {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'watermark-test-'));
        try {
            const input = path.join(dir, 'input.mp4');
            const output = path.join(dir, 'output.mp4');
            await run(['-f', 'lavfi', '-i', 'color=c=black:s=320x240:r=10:d=10',
                ...(withAudio ? ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=10', '-c:a', 'aac'] : []),
                '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-t', '10', input]);
            const result = await watermarkAIVideo((await fs.readFile(input)).toString('base64'));
            assert.ok(Buffer.isBuffer(result) && result.length > 0);
            await fs.writeFile(output, result);
            const decoded = await run(['-i', output, '-map', '0:v:0', '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:1']);
            const frameSize = 320 * 240;
            const count = decoded.stdout.length / frameSize;
            assert.ok(count >= 99 && count <= 101, `Expected 10 seconds at 10 fps; got ${count} frames`);
            const centers = [[56, 56], [264, 120], [56, 184]];
            for (const [frame, expected] of [[10, 0], [29, 0], [31, 1], [59, 1], [61, 2], [89, 2], [91, 0]]) {
                for (let position = 0; position < centers.length; position++) {
                    const [x, y] = centers[position];
                    const pixel = decoded.stdout[frame * frameSize + y * 320 + x];
                    assert.ok(position === expected ? pixel > 70 : pixel < 20,
                        `Frame ${frame}, position ${position}: unexpected brightness ${pixel}`);
                }
            }
            if (withAudio) {
                const audio = await run(['-i', output, '-map', '0:a:0', '-f', 's16le', '-ac', '1', '-ar', '8000', 'pipe:1']);
                assert.ok(audio.stdout.length >= 158000 && audio.stdout.length <= 164000, 'Audio duration changed');
                assert.ok(audio.stdout.some(byte => byte !== 0), 'Audio became silent');
            }
        } finally {
            await fs.rm(dir, { recursive: true, force: true });
        }
    });
}

test('invalid video rejects with an FFmpeg error', async () => {
    await assert.rejects(watermarkAIVideo(Buffer.from('not a video').toString('base64')), /FFmpeg failed/);
});
