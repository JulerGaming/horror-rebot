// Approved edits only. Keep the journal outside the repository and source-reading tools.
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const root = fs.realpathSync(__dirname);
const hash = (text) => crypto.createHash('sha256').update(text).digest('hex');
const journal = path.join(os.homedir(), '.bismuth-code-edits', hash(root) + '.json');
let edits = [];
let writable = true;
function target(filePath) {
    if (typeof filePath !== 'string' || !filePath) throw new Error('Invalid edit path');
    const abs = path.resolve(root, filePath);
    const rel = path.relative(root, abs);
    if (!rel || rel.startsWith('..' + path.sep) || rel === '..' || path.isAbsolute(rel)) throw new Error('Edit escapes project');
    const parts = rel.split(path.sep);
    if (parts.some(p => /^(\.git|node_modules|\.env(?:\..*)?|memory\.json(?:\.tmp)?)$/i.test(p))) throw new Error('Protected edit target');
    let current = root;
    for (const part of parts) {
        current = path.join(current, part);
        try { if (fs.lstatSync(current).isSymbolicLink()) throw new Error('Symlink edit targets are not allowed'); }
        catch (err) { if (err.code !== 'ENOENT') throw err; }
    }
    return abs;
}
function save() {
    if (!writable) throw new Error('Edit journal is unavailable; existing data preserved');
    fs.mkdirSync(path.dirname(journal), { recursive: true, mode: 0o700 });
    const temp = journal + '.tmp';
    const fd = fs.openSync(temp, 'w', 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(edits), 'utf8'); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    fs.renameSync(temp, journal);
}
try {
    const saved = JSON.parse(fs.readFileSync(journal, 'utf8'));
    if (!Array.isArray(saved) || saved.some(e => !e || typeof e.id !== 'string' || typeof e.filePath !== 'string' || typeof e.oldString !== 'string' || typeof e.newString !== 'string')) throw new Error('Invalid edit journal');
    edits = saved;
} catch (err) {
    if (err.code !== 'ENOENT') {
        writable = false;
        console.error('Cannot load approved edit journal; automatic edits disabled:', err.message);
    }
}
function enqueue(edit) {
    target(edit.filePath);
    if (typeof edit.oldString !== 'string' || typeof edit.newString !== 'string') throw new Error('Invalid edit text');
    if (edits.some(e => e.id === edit.id)) throw new Error('Duplicate edit ID');
    const record = { id: edit.id, filePath: edit.filePath, oldString: edit.oldString, newString: edit.newString };
    edits.push(record);
    try { save(); } catch (err) { edits.pop(); throw err; }
}
function apply(id) {
    if (!writable) throw new Error('Edit journal is unavailable');
    const edit = edits.find(e => e.id === id);
    if (!edit) return false;
    const abs = target(edit.filePath);
    const exists = fs.existsSync(abs);
    const current = exists ? fs.readFileSync(abs, 'utf8') : '';
    const state = hash((exists ? 'file:' : 'missing:') + current);
    // A crash after the file write but before journal cleanup must not append twice.
    if (edit.after && state === edit.after) {
        edits = edits.filter(e => e.id !== id);
        save();
        return false;
    }
    if (edit.before && state !== edit.before) throw new Error('File changed since interrupted edit; retained for review');
    if (edit.oldString && (!exists || current.split(edit.oldString).length - 1 !== 1)) throw new Error('Original text changed or is not unique; retained for review');
    const updated = edit.oldString === '' ? current + edit.newString : current.replace(edit.oldString, edit.newString);
    edit.before = state;
    edit.after = hash('file:' + updated);
    save();
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const temp = abs + '.approved-edit-' + crypto.randomBytes(8).toString('hex');
    const fd = fs.openSync(temp, 'wx', exists ? fs.statSync(abs).mode & 0o777 : 0o644);
    try { fs.writeFileSync(fd, updated, 'utf8'); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    fs.renameSync(temp, abs);
    edits = edits.filter(e => e.id !== id);
    save();
    return true;
}
function recover() {
    if (!writable) return;
    for (const edit of [...edits]) {
        try {
            if (apply(edit.id)) console.log('Recovered approved edit to ' + edit.filePath + '; restart again to load changed source if already loaded.');
        } catch (err) { console.error('Approved edit retained for review (' + edit.id + '): ' + err.message); }
    }
}
module.exports = { enqueue, apply, recover };
