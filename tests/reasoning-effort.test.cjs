const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { REST, ApplicationCommandOptionType } = require("discord.js");

test("reasoning effort is private, persists per user and resets independently of models", async t => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "bismuth-effort-"));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    t.mock.method(os, "homedir", () => home);
    const preferences = require.resolve("../model-preferences");
    delete require.cache[preferences];
    t.after(() => { delete require.cache[preferences]; });
    const { handleReasoningEffort, readReasoningEffort } = require("../model-preferences");
    const directory = path.join(home, ".bismuth-models");
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, "123-chat.txt"), "gpt-5.4");
    fs.writeFileSync(path.join(directory, "123-image.txt"), "gpt-image-1");

    async function choose(id, effort) {
        let reply;
        await handleReasoningEffort({
            user: { id },
            options: { getString: name => name === "effort" ? effort : undefined },
            reply: async payload => { reply = payload; },
        });
        assert.deepEqual(reply.flags, ["Ephemeral"]);
    }

    assert.equal(readReasoningEffort("123"), undefined);
    await choose("123", "high");
    await choose("456", "low");
    await choose("123", "invalid");
    assert.equal(readReasoningEffort("123"), "high");
    await choose("123", "default");
    await choose("123", "default");
    assert.equal(fs.existsSync(path.join(directory, "123-reasoning-effort.txt")), false);
    delete require.cache[preferences];
    const reloaded = require(preferences);
    assert.equal(reloaded.readReasoningEffort("123"), undefined);
    assert.equal(reloaded.readReasoningEffort("456"), "low");
    assert.equal(fs.existsSync(path.join(directory, "123-reasoning-effort.txt")), false);
    fs.writeFileSync(path.join(directory, "123-reasoning-effort.txt"), "invalid");
    assert.equal(reloaded.readReasoningEffort("123"), undefined);
    assert.equal(fs.readFileSync(path.join(directory, "123-chat.txt"), "utf8"), "gpt-5.4");
    assert.equal(fs.readFileSync(path.join(directory, "123-image.txt"), "utf8"), "gpt-image-1");
});

test("the selected model receives only supported effort overrides", () => {
    const { reasoningForModel } = require("../model-preferences");
    for (const effort of ["low", "medium", "high", "xhigh", "max"]) {
        assert.deepEqual(reasoningForModel("gpt-6-astra", effort), { effort });
    }
    for (const effort of ["none", "minimal", "default", "invalid", undefined]) {
        assert.equal(reasoningForModel("gpt-6-astra", effort), undefined);
    }
    assert.equal(reasoningForModel("gpt-4o-mini", "high"), undefined);
    assert.deepEqual(reasoningForModel("gpt-5.1", "none"), { effort: "none" });
});

test("/reasoning-effort offers all levels and a default wherever /model is available", async t => {
    t.mock.method(console, "log", () => {});
    t.mock.method(require("dotenv"), "config", () => ({}));
    let commands;
    t.mock.method(REST.prototype, "put", async (_, { body }) => { commands = body; });
    await require("../slash-deploy").slashRegister();
    const model = commands.find(command => command.name === "model").toJSON();
    const effort = commands.find(command => command.name === "reasoning-effort").toJSON();
    assert.deepEqual(effort.contexts, model.contexts);
    assert.deepEqual(effort.integration_types, model.integration_types);
    const [option] = effort.options;
    assert.equal(option.name, "effort");
    assert.equal(option.required, true);
    assert.equal(option.type, ApplicationCommandOptionType.String);
    assert.deepEqual(option.choices.map(choice => choice.value).sort(),
        ["default", "high", "low", "max", "medium", "minimal", "none", "xhigh"]);
});
