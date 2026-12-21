import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';
import { fixture } from '../tools/qa/graph-data.mjs';
import { mockComfy, resultImage } from '../tools/qa/mock-comfy.mjs';

const previews = [];
mock.module('electron', { exports: {
    app: { getVersion: () => 'test' }, ipcMain: {}, shell: {},
    BrowserWindow: { getAllWindows: () => [{ webContents: { send: (...args) => previews.push(args) } }] },
    net: { request: ({ url, method, headers }) => request(url, { method, headers }) },
} });
mock.module('../scripts/webserver/back/wsService.js', { exports: { sendToClient: () => true } });
mock.module('../scripts/main/modelList.js', { exports: { getLoRAList: () => [] } });
const {
    runComfyUI, runComfyUI_Regional, openWsComfyUI, closeWsComfyUI, cancelComfyUI, cancelAllComfyUI,
} = await import('../scripts/main/generate_backend_comfyui.js');
const { tryAcquireBackendBusy, releaseBackendBusy } = await import('../main-common.js');

async function setup(t) {
    const server = await mockComfy();
    t.after(async () => {
        await cancelAllComfyUI();
        server.stop();
    });
    server.start = async (owner = 'none', regional = false) => {
        const generate = regional ? runComfyUI_Regional : runComfyUI;
        const response = await generate({ ...fixture(false, regional), addr: server.addr, uuid: owner });
        assert.doesNotMatch(response, /^Error/);
        return JSON.parse(response).prompt_id;
    };
    server.checkLock = async (available = true) => {
        const args = ['ComfyUI', server.addr, 'another-client'];
        const result = await tryAcquireBackendBusy(...args);
        if (result.acquired) await releaseBackendBusy(...args);
        assert.equal(result.acquired, available);
    };
    return server;
}

const config = { timeout: 30000 };

test('cached output completed before WS attach uses its own history, including reserved filename characters', config, async t => {
    const server = await setup(t);
    server.ready = true;
    const id = await server.start();
    await server.checkLock(false);
    assert.equal(await openWsComfyUI(id), resultImage);
    assert.deepEqual(server.calls, ['/prompt', '/history/' + id, '/view']);
    assert.ok(server.graphs[0].client_id && server.graphs[0].prompt['29']);
    await server.checkLock();
    assert.match(await openWsComfyUI(id), /Unknown/);
    await cancelComfyUI();
    assert.deepEqual(server.actions, []);
});

test('idle status, unrelated progress, foreign events and stale close cannot finish the current job', config, async t => {
    const server = await setup(t);
    server.ready = true;
    const first = await server.start();
    assert.equal(await openWsComfyUI(first), resultImage);
    server.ready = false;
    server.read = Promise.withResolvers();
    const id = await server.start('none', true);
    const pending = openWsComfyUI(id);
    await server.read.promise;
    await closeWsComfyUI(first);
    server.emit('status', { status: { exec_info: { queue_remaining: 0 } }, sid: 'unrelated' });
    server.emit('progress', { value: 1, max: 10, prompt_id: first });
    server.emit('execution_error', { prompt_id: first });
    server.emit('executing', { node: null, prompt_id: first });
    await wait(30);
    assert.match(await openWsComfyUI(id), /busy/);
    await server.checkLock(false);
    assert.equal(previews.length, 0);
    server.emit('progress', { value: 2, max: 10, prompt_id: id });
    server.ready = true;
    server.emit('executing', { node: null, prompt_id: id });
    assert.equal(await pending, resultImage);
    assert.deepEqual(previews.at(-1)[1].args, [2, 10]);
    await server.checkLock();
});

test('two backends and two owners keep independent locks, sockets and targeted cancellation', config, async t => {
    const a = await setup(t);
    const b = await setup(t);
    const [idA, idB] = await Promise.all([a.start('browser1'), b.start('browser2')]);
    const pendingA = openWsComfyUI(idA, true, '29', 'browser1');
    const pendingB = openWsComfyUI(idB, true, '29', 'browser2');
    await Promise.all([a.read.promise, b.read.promise]);
    assert.match(await openWsComfyUI(idA, true, '29', 'browser2'), /Unknown/);
    await closeWsComfyUI(idA, 'browser2');
    await cancelComfyUI('none');
    assert.deepEqual(a.actions, []);
    await cancelComfyUI('browser1');
    assert.equal(await pendingA, 'Error: Cancelled');
    assert.deepEqual(a.actions, [['/api/jobs/' + idA + '/cancel', {}]]);
    await a.checkLock();
    await b.checkLock(false);
    assert.deepEqual(b.actions, []);
    b.ready = true;
    b.emit('executing', { node: null, prompt_id: idB });
    assert.equal(await pendingB, resultImage);
    await b.checkLock();
});

test('cancel during POST waits for an actual ID without a global interrupt', config, async t => {
    const server = await setup(t);
    const pause = Promise.withResolvers();
    server.pause = pause.promise;
    const pending = runComfyUI({ ...fixture(false, false), addr: server.addr });
    const id = await server.submitted.promise;
    await cancelComfyUI();
    assert.deepEqual(server.actions, []);
    pause.resolve();
    assert.equal(await pending, 'Error: Cancelled');
    assert.deepEqual(server.actions, [['/api/jobs/' + id + '/cancel', {}]]);
    await server.checkLock();
});

test('preparation error, rejected graph and malformed success body release the real backend lock', config, async t => {
    const server = await setup(t);
    await assert.doesNotReject(async () => {
        assert.match(await runComfyUI({ addr: server.addr, unet: { enable: true } }), /^Error/);
    });
    await server.checkLock();
    const job = { ...fixture(false, false), addr: server.addr };
    server.status = 400;
    assert.match(await runComfyUI(job), /Error HTTP 400/);
    await server.checkLock();
    server.status = null;
    server.invalid = true;
    assert.match(await runComfyUI(job), /^Error/);
    await server.checkLock();
});

test('node failure and interrupted generation return a reason and free the slot', config, async t => {
    const server = await setup(t);
    for (const [event, expected] of [['execution_error', /KSampler.*missing/], ['execution_interrupted', /Cancelled/]]) {
        server.read = Promise.withResolvers();
        const id = await server.start();
        const result = openWsComfyUI(id);
        await server.read.promise;
        server.emit(event, { prompt_id: id, node_type: 'KSampler', exception_message: 'missing input' });
        assert.match(await result, expected);
        await server.checkLock();
    }
});

test('history failure beats a partial image and wrong output IDs cannot select a different node', config, async t => {
    const server = await setup(t);
    server.ready = true;
    server.output = '14';
    server.historyStatus = { status_str: 'error', messages: [['execution_interrupted', {}]] };
    assert.match(await openWsComfyUI(await server.start(), true, '14'), /Cancelled/);
    server.historyStatus = null;
    assert.match(await openWsComfyUI(await server.start()), /missing.*29/);
    assert.equal(await openWsComfyUI(await server.start(), true, '14'), resultImage);
    await server.checkLock();
});

test('legacy cancellation uses only a known version and an exact ID', config, async t => {
    const server = await setup(t);
    server.cancelStatus = 404;
    server.version = '0.20.0';
    const id = await server.start();
    const pending = openWsComfyUI(id);
    await server.read.promise;
    await cancelComfyUI();
    assert.equal(await pending, 'Error: Cancelled');
    assert.deepEqual(server.actions, [
        ['/api/jobs/' + id + '/cancel', {}], ['/queue', { delete: [id] }], ['/interrupt', { prompt_id: id }],
    ]);
    await server.checkLock();
});

test('no global fallback when an old server ignores IDs or a new one refuses cancellation', config, async t => {
    for (const [status, version] of [[405, '0.3.1'], [403, '0.49.0'], [500, '0.49.0'], [200, '0.49.0']]) {
        const server = await setup(t);
        server.cancelStatus = status;
        server.cancelReply = {};
        server.version = version;
        const id = await server.start();
        const pending = openWsComfyUI(id);
        await server.read.promise;
        await cancelComfyUI();
        assert.match(await pending, /Check cancellation/);
        assert.deepEqual(server.actions, [['/api/jobs/' + id + '/cancel', {}]]);
        await server.checkLock();
    }
});

test('an externally removed job releases its lock only after an explicit by-ID response', config, async t => {
    const server = await setup(t);
    const id = await server.start();
    server.missing = true;
    const pending = openWsComfyUI(id);
    await server.read.promise;
    const idle = () => server.emit('status', { status: { exec_info: { queue_remaining: 0 } } });
    const timer = setInterval(idle, 40);
    try {
        assert.match(await pending, /no longer in the queue/);
        assert.equal(server.calls.includes('/api/jobs/' + id), true);
        assert.deepEqual(server.actions, []);
        await server.checkLock();
    } finally {
        clearInterval(timer);
    }
});
