const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

// Keep each Discord user's choices private and outside the git checkout.
const directory = path.join(os.homedir(), '.bismuth-models');
function preferencePath(id, key) {
    if (!/^\d+$/.test(id) || !['chat', 'image', 'reasoning-effort'].includes(key)) {
        throw new Error('Invalid preference key');
    }
    return path.join(directory, `${id}-${key}.txt`);
}

function readPreference(id, key) {
    try {
        return fs.readFileSync(preferencePath(id, key), 'utf8');
    } catch (err) {
        if (err.code !== 'ENOENT') console.warn('Unable to read model preference');
    }
}

function savePreference(id, key, value) {
    const file = preferencePath(id, key);
    if (value === undefined) {
        fs.rmSync(file, { force: true });
        return;
    }
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, value, { mode: 0o600 });
}

const effortChoices = [
    { name: 'Default (reset)', value: 'default' },
    { name: 'None (some GPT-5 models)', value: 'none' },
    { name: 'Minimal (some GPT-5 models)', value: 'minimal' },
    { name: 'Low', value: 'low' },
    { name: 'Medium', value: 'medium' },
    { name: 'High', value: 'high' },
    { name: 'Extra high', value: 'xhigh' },
    { name: 'Max', value: 'max' },
];

function isEffort(value) {
    return value !== 'default' && effortChoices.some(choice => choice.value === value);
}

function readReasoningEffort(id) {
    const value = readPreference(id, 'reasoning-effort');
    return isEffort(value) ? value : undefined;
}

async function handleReasoningEffort(interaction) {
    const effort = interaction.options.getString('effort', true);
    const reply = content => interaction.reply({ content, flags: ['Ephemeral'] });
    if (effort !== 'default' && !isEffort(effort)) {
        return reply('Choose a reasoning effort from the list.');
    }
    try {
        savePreference(interaction.user.id, 'reasoning-effort', effort === 'default' ? undefined : effort);
    } catch (err) {
        console.warn('Could not save reasoning effort:', err.code || err.name);
        return reply('Could not save your reasoning effort. Please try again.');
    }
    if (effort === 'default') return reply('Your reasoning effort is back to the model’s default.');
    return reply(`Saved **${effort}** for your AI replies. Models that don’t support this level will use their default. Choose **Default** to reset.`);
}

// Model discovery can change the actual model after the user sets a preference.
function reasoningForModel(model, effort) {
    if (!isEffort(effort) || /^gpt-4(?:o|\.|-|$)/.test(model)) return undefined;
    if (/^gpt-6(?:\.|-|$)/.test(model) && ['none', 'minimal'].includes(effort)) return undefined;
    return { effort };
}

module.exports = {
    readPreference, savePreference, effortChoices, handleReasoningEffort, readReasoningEffort, reasoningForModel,
};
