'use strict';

// ZIP STORE with ASCII paths. No disk, shell or execution of entry contents.
function zip(entries) {
    const { crc32 } = require('node:zlib');
    const body = [], directory = [];
    let offset = 0, size = 0;
    for (const [path, bytes] of entries) {
        const name = Buffer.from(path);
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(33, 12); // 1980-01-01
        local.writeUInt32LE(crc32(bytes), 14);
        local.writeUInt32LE(bytes.length, 18);
        local.writeUInt32LE(bytes.length, 22);
        local.writeUInt16LE(name.length, 26);
        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50);
        central.writeUInt16LE(20, 4);
        local.copy(central, 6, 4, 30);
        central.writeUInt32LE(offset, 42);
        body.push(local, name, bytes);
        directory.push(central, name);
        offset += 30 + name.length + bytes.length;
        size += 46 + name.length;
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(size, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...body, ...directory, end]);
}

function grin() {
    const canvas = require('canvas').createCanvas(512, 512);
    const ctx = canvas.getContext('2d');
    function oval(x, y, w, h, color) {
        ctx.beginPath();
        ctx.ellipse(x, y, w, h, 0, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
    }
    const shade = ctx.createRadialGradient(210, 154, 20, 256, 250, 248);
    shade.addColorStop(0, '#312637');
    shade.addColorStop(0.88, '#050308');
    shade.addColorStop(1, '#642637');
    oval(256, 256, 222, 246, shade);
    for (const x of [162, 350]) {
        const y = x === 162 ? 172 : 159;
        oval(x, y, 59, 67, '#090409');
        oval(x, y, 47, 53, '#fff4d9');
        oval(x, y, 42, 48, '#0a0509');
        ctx.shadowBlur = 25;
        ctx.shadowColor = '#ff0033';
        oval(x, y, 12, 20, '#ff1235');
        ctx.shadowBlur = 0;
        oval(x - 2, y - 4, 4, 8, '#fff');
    }
    ctx.beginPath();
    ctx.moveTo(67, 232);
    ctx.bezierCurveTo(151, 348, 351, 352, 445, 219);
    ctx.bezierCurveTo(391, 514, 132, 526, 67, 232);
    ctx.closePath();
    ctx.fillStyle = '#fff1d2';
    ctx.fill();
    ctx.clip();
    ctx.strokeStyle = '#180710';
    ctx.lineWidth = 5;
    ctx.beginPath();
    for (let i = -8; i <= 8; i++) {
        ctx.moveTo(256 + i * 20, 220);
        ctx.lineTo(256 + i * 28, 460);
    }
    ctx.moveTo(67, 232);
    ctx.bezierCurveTo(138, 432, 374, 428, 445, 219);
    ctx.stroke();
    return canvas.toBuffer('image/png');
}

function sound(hit) {
    const rate = 22050, count = rate * (hit ? 1 : 6);
    const wav = Buffer.alloc(44 + count * 2);
    wav.write('RIFF');
    wav.writeUInt32LE(wav.length - 8, 4);
    wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(rate, 24);
    wav.writeUInt32LE(rate * 2, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write('data', 36);
    wav.writeUInt32LE(count * 2, 40);
    const { sin, PI, tanh, exp, random } = Math;
    for (let i = 0; i < count; i++) {
        const t = i / rate, p = 2 * PI * t;
        const sample = hit
            ? exp(-5 * t) * (sin(9000 * t - 3500 * t * t) + random() * 2 - 1)
            : 0.5 * sin(55 * p) + sin(2 * p) ** 4 * tanh(4 * sin(180 * p + 13 * sin(4 * p)));
        wav.writeInt16LE(Math.round(9000 * sample * Math.min(1, i / 60, (count - i) / 60)), 44 + i * 2);
    }
    return wav;
}

module.exports = { zip, grin, sound };
