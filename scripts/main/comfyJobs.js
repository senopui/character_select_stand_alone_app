import { postJson, requestBytes } from './backendHttp.js';

// The job endpoint distinguishes an externally removed item from a long
// sampler step. Only its specific JSON error proves that this job vanished.
// Some older servers have no /api/jobs route at all.
export async function jobDisappeared(base, id, options) {
    const { status, data } = await requestBytes(base + '/api/jobs/' + encodeURIComponent(id), options);
    if (status !== 404) return false;
    try {
        return JSON.parse(data.toString('utf8'))?.error === 'Job not found';
    } catch {
        return false;
    }
}

export async function cancelById(base, id, timeout) {
    if (!id || id === '.' || id === '..') throw Error('Missing ComfyUI job ID');
    const post = (route, body) => postJson(base + route, body, { timeout });
    // Pinned ComfyUI handles pending -> running races atomically and treats a
    // finished or absent ID as a harmless no-op.
    const result = await post('/api/jobs/' + encodeURIComponent(id) + '/cancel', {});
    if (result.status === 200) {
        const reply = JSON.parse(result.data.toString('utf8'));
        if (typeof reply?.cancelled !== 'boolean') throw Error('Invalid ComfyUI cancellation result');
        return;
    }
    if (![404, 405].includes(result.status)) throw Error('ComfyUI refused cancellation (HTTP ' + result.status + ')');

    // Legacy builds may treat *any* interrupt as global. Only use the older
    // route for versions known to understand a prompt_id. Never retry a
    // rejected or malformed response through an alternative endpoint.
    const stats = await requestBytes(base + '/system_stats', { timeout });
    const version = stats.status === 200 && JSON.parse(stats.data.toString('utf8'))?.system?.comfyui_version;
    const match = /^(\d+)\.(\d+)\.(\d+)(?:$|[-+])/.exec(version);
    if (!match || !(+match[1] > 0 || +match[2] > 3 || (+match[2] === 3 && +match[3] >= 76))) {
        throw Error('Targeted cancellation is unavailable on this ComfyUI server');
    }
    const removed = await post('/queue', { delete: [id] });
    const stopped = await post('/interrupt', { prompt_id: id });
    if (removed.status !== 200 || stopped.status !== 200) throw Error('ComfyUI refused cancellation');
}
