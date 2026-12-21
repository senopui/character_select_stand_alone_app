import test from 'node:test';
import assert from 'node:assert/strict';
import { formatTagForPrompt } from '../scripts/renderer/prompt/tagFormat.js';
import { serializeExclusionRules, serializePromptTextFast, serializePromptTextSync } from '../scripts/renderer/prompt/promptSerialize.js';
import { resolvePinnedFromSelection, serializePinnedItem } from '../scripts/renderer/prompt/promptPinnedTags.js';
import { processRandomString } from '../scripts/renderer/tools/nestedBraceParsing.js';
import { filterPrompts } from '../scripts/renderer/prompt/promptFilter.js';

for (const run of [serializePromptTextFast, value => serializePromptTextSync(value, { isPinned: () => true })]) {
    test('literal round trips in tag and text modes / ' + (run.name || 'chips'), () => {
        for (const text of [
            'score_7, score_3, score_9_up', '(score_7, score_6:1.2)', '__sky_color__, 16:9, :d',
            'lantern, <lora:folder/blue_sky.safetensors:0.75:0.5>',
            'A sign reads "TRACK_A: 10:30,FOO_(a:1.4)".',
            'A sign reads “WEST_GATE: 1,2”.',
            '{"scene":"A_B,C","boxes":[{"x":23,"label":"10:30"}]}',
        ]) assert.equal(run(text), text);
        assert.equal(run('blue_hair, (blue_eyes:1.1)'), 'blue hair, (blue eyes:1.1)');
        assert.equal(run(String.raw`tag_\(artist\)`), String.raw`tag \(artist\)`);
    });
}
test('pinned and autocomplete score tags remain literal', () => {
    assert.equal(formatTagForPrompt('<b>score_7</b> (82)'), 'score_7');
    const item = resolvePinnedFromSelection('score_7', { known: true, prompt: 'score_7' });
    assert.equal(serializePinnedItem({ ...item, weight: 1.25 }), '(score_7:1.25)');
    assert.equal(serializePinnedItem({ text: 'blue_sky, score_1' }), 'blue sky, score_1');
    assert.equal(formatTagForPrompt('artist:blue_hair'), 'artist blue hair');
});
test('random choices and exclusions protect quoted lettering, LoRA and JSON', () => {
    const json = '{"caption":"{east|west}","subject":{"x":0.5}}';
    assert.equal(processRandomString(json, 0), json);
    assert.equal(processRandomString('[color=red]' + json + '[/color]', 1), '[color=red]' + json + '[/color]');
    const value = 'red, "{red|blue}  X,Y", <lora:red:1>, {red|blue}';
    assert.equal(processRandomString(value, 1), 'red, "{red|blue}  X,Y", <lora:red:1>, blue');
    assert.equal(filterPrompts(value, value, 'red:green').positivePrompt,
        'green, "{red|blue}  X,Y", <lora:red:1>, {green|blue}');
});

test('exclusions preserve operators, quoted replacements and complete structured prompts', () => {
    const rules = serializeExclusionRules('red_hair:blue_hair, sign:"HELLO,RED_A: 4", score_7');
    assert.equal(rules, 'red hair:blue hair, sign:"HELLO,RED_A: 4", score_7');
    const input = 'red hair, sign, score_7, "red hair"';
    assert.equal(filterPrompts(input, '', rules).positivePrompt, 'blue hair, "HELLO,RED_A: 4", "red hair"');
    const json = '{"sign":"A_B", "boxes":[{"x":23,"y":12}]}';
    const colored = '[color=red]' + json + '[/color]';
    assert.deepEqual(filterPrompts(json, colored, '23:99, sign'),
        { positivePrompt: json, positivePromptColored: colored });
});

test('numeric filters cannot remove or rewrite protected text indices', () => {
    const text = '0, "0", <lora:1:1>, "2", 1';
    assert.equal(filterPrompts(text, text, '0, 1:3, 2').positivePrompt, '"0", <lora:1:1>, "2", 3');
});
