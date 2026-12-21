import { ipcMain } from 'electron';
import { postJson } from './backendHttp.js';
import { localAIRequest } from '../localAIRequest.js';

const CAT = '[ModelAPI]';
const aiRequests = new Map();

function cancelAiRequest(requestId) {
    const controller = aiRequests.get(String(requestId || ''));
    if (!controller || controller.signal.aborted) return false;
    controller.abort();
    return true;
}

function remoteChatUrl(apiUrl) {
    const raw = String(apiUrl || '').trim();
    let url;
    try {
        url = new URL(raw);
    } catch {
        return raw;
    }
    const path = url.pathname.replace(/\/+$/, '');
    if (path.endsWith('/chat/completions')) return url.href;
    url.pathname = `${path}/chat/completions`;
    return url.href;
}

async function sendChat({ requestId, timeout }, url, payload, headers) {
    const id = String(requestId || '');
    const controller = new AbortController();
    if (id) aiRequests.set(id, controller);
    try {
        const { status, data } = await postJson(url, payload, { headers, timeout, signal: controller.signal });
        // Decode once. UTF-8 text can span multiple network chunks.
        const text = data.toString('utf8');
        return status === 200 ? text : `${CAT} HTTP error: ${status} - ${text}`;
    } catch (error) {
        return 'Error: ' + error.message;
    } finally {
        if (id && aiRequests.get(id) === controller) aiRequests.delete(id);
    }
}

async function remoteAI(options) {
    const { apiUrl, apiKey, modelSelect, userPrompt, systemPrompt, temperature, maxTokens } = options;
    const payload = {
        model: modelSelect,
        messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: String(userPrompt || '') },
        ],
    };
    if (Number.isFinite(Number(temperature))) payload.temperature = Number(temperature);
    if (Number.isFinite(Number(maxTokens)) && Number(maxTokens) > 0) payload.max_tokens = Number(maxTokens);
    return sendChat(options, remoteChatUrl(apiUrl), payload, { Authorization: `Bearer ${apiKey}` });
}

async function localAI(options) {
    return sendChat(options, options.apiUrl, localAIRequest(options));
}

function setupModelApi() {
    ipcMain.handle('request-ai-remote', (_event, options) => remoteAI(options));
    ipcMain.handle('request-ai-local', (_event, options) => localAI(options));
    ipcMain.handle('cancel-ai-request', (_event, requestId) => cancelAiRequest(requestId));
}

export { setupModelApi, remoteAI, localAI, cancelAiRequest };
