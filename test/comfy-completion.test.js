import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { watchComfyResult } from '../scripts/main/comfyCompletion.js';

function job(t, read) {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const controller = new AbortController();
    const socket = new EventEmitter();
    const events = [];
    const result = watchComfyResult({
        id: 'target', timeout: 5000, read, socket, signal: controller.signal,
        preview: frame => events.push(frame), progress: event => events.push(event.type),
    });
    const send = (type, extra = {}) => socket.emit('message', Buffer.from(JSON.stringify({
        type, data: { prompt_id: 'target', ...extra },
    })));
    const tick = async ms => {
        t.mock.timers.tick(ms);
        await Promise.resolve();
    };
    t.after(() => {
        assert.deepEqual(socket.eventNames(), []);
    });
    return { controller, send, result, tick, socket, events };
}

test('quiet sampler polls again after progress and accepts only a complete read', async t => {
    let reads = 0;
    const { tick, result, send, events, socket } = job(t, async () => ++reads === 4 ? 'decoded' : null);
    await tick(0);
    await tick(4900);
    send('progress');
    await tick(4999);
    assert.equal(reads, 1);
    send('progress', { prompt_id: 'other' });
    socket.emit('message', Buffer.from('binary'), true);
    assert.deepEqual(events, ['progress', Buffer.from('binary')]);
    for (const ms of [1, 5000, 5000]) await tick(ms);
    assert.equal(await result, 'decoded');
    await tick(20000);
    assert.equal(reads, 4);
});

test('a terminal event during an outstanding read coalesces callbacks and bounds retries', async t => {
    let reads = 0;
    const first = Promise.withResolvers();
    const { send, result, tick } = job(t, () => ++reads === 1 ? first.promise : null);
    send('executing', { node: null });
    send('executing', { node: null });
    assert.equal(reads, 1);
    first.resolve(null);
    await tick(0);
    for (let i = 0; i < 5; i++) await tick(200);
    assert.match(await result, /No output/);
    assert.equal(reads, 5);
});

test('aborting a live history read propagates the reason and ignores a late result', async t => {
    let inner;
    const gate = Promise.withResolvers();
    const { controller, result } = job(t, signal => { inner = signal; return gate.promise; });
    controller.abort(new Error('Cancelled'));
    assert.ok(inner.aborted);
    gate.resolve('wrong image');
    assert.equal(await result, 'Error: Cancelled');
});

test('socket error or close releases listeners during an outstanding read', async t => {
    for (const [event, detail, expected] of [['close', 1011, /1011/], ['error', Error('disconnected'), /disconnected/]]) {
        await t.test(event, async child => {
            const { socket, result } = job(child, () => new Promise(() => {}));
            socket.emit(event, detail);
            assert.match(await result, expected);
        });
    }
});
