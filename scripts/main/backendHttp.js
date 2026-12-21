import { net } from 'electron';

// Electron's net.ClientRequest has abort(), but no Node-style timeout option.
// Apply one deadline to both the upload and the full response body.
export function requestBytes(url, { method = 'GET', headers = {}, body, timeout, signal } = {}) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(new Error('cancelled'));
        const request = net.request({ method, url, headers });
        let timer, settled = false;
        function finish(error, value) {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            signal?.removeEventListener('abort', onCancel);
            if (error) reject(error);
            else resolve(value);
        }
        function abort(error) {
            if (settled) return;
            finish(error);
            request.abort();
        }
        function onCancel() {
            abort(new Error('cancelled'));
        }
        signal?.addEventListener('abort', onCancel, { once: true });
        const ms = Number(timeout);
        if (Number.isFinite(ms) && ms > 0 && ms <= 2147483647) {
            timer = setTimeout(() => abort(new Error(`Request timed out after ${ms}ms`)), ms);
        }
        request.on('error', error => finish(error));
        request.on('abort', () => finish(new Error('Request aborted')));
        // The upload stream can close before response headers arrive.
        request.on('response', response => {
            const chunks = [];
            response.on('error', error => finish(error));
            response.on('aborted', () => finish(new Error('Incomplete response')));
            response.on('data', chunk => chunks.push(chunk));
            response.on('end', () => finish(null, {
                status: response.statusCode, data: Buffer.concat(chunks),
            }));
        });
        try {
            if (body != null) request.write(body);
            request.end();
        } catch (error) {
            abort(error);
        }
    });
}

export function postJson(url, payload, options = {}) {
    return requestBytes(url, {
        ...options, method: 'POST',
        headers: { 'Content-Type': 'application/json', ...options.headers },
        body: JSON.stringify(payload),
    });
}
