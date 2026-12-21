// The HTTP response to POST /prompt and the WS completion can arrive in
// either order. Only accept the requested job's entry in /history/{id}.
export function watchComfyResult({ socket, id, timeout, signal, read, progress, preview }) {
    return new Promise(resolve => {
        let done = false;
        let busy = false;
        let again = false;
        let terminal = false;
        let retries = 0;
        let timer;
        const http = new AbortController();

        function finish(value) {
            if (done) return;
            done = true;
            clearTimeout(timer);
            socket.off('message', message);
            socket.off('close', closed);
            socket.off('error', failed);
            signal?.removeEventListener('abort', cancelled);
            http.abort();
            resolve(value);
        }
        function cancelled() {
            finish(signal.reason instanceof Error ? 'Error: ' + signal.reason.message : 'Error: Cancelled');
        }
        function closed(code) {
            finish(`Error: WebSocket closed (${code})`);
        }
        function failed(error) {
            finish('Error: ' + error.message);
        }
        function arm(ms = timeout) {
            clearTimeout(timer);
            if (!done && !busy) timer = setTimeout(check, ms);
        }

        async function check() {
            if (done) return;
            if (busy) {
                again = true;
                return;
            }
            busy = true;
            clearTimeout(timer);
            try {
                // A successful but empty history response is normal during a
                // long sampler step. It also confirms HTTP is still reachable.
                const result = await read(http.signal);
                if (result != null) return finish(result);
            } catch (error) {
                return failed(error);
            } finally {
                busy = false;
            }
            if (done) return;
            if (again) {
                again = false;
                return check();
            }
            if (terminal && ++retries > 3) return finish('Error: No output in ComfyUI history');
            arm(terminal ? 200 : timeout);
        }

        function message(data, binary) {
            if (done) return;
            if (binary || data?.[0] === 0) return preview(data);
            let event;
            try {
                event = JSON.parse(data.toString('utf8'));
            } catch {
                return preview(data);
            }
            const detail = event?.data || {};
            if (detail.prompt_id != null && detail.prompt_id !== id) return;
            if (event?.type === 'status') {
                // Queue depth is global. Idle alone cannot identify a result.
                if (detail.status?.exec_info?.queue_remaining === 0) void check();
                return;
            }
            if (detail.prompt_id === id) {
                if (event.type === 'execution_interrupted') return finish('Error: Cancelled');
                if (event.type === 'execution_error') {
                    const node = detail.node_type || detail.node_id || 'node';
                    const reason = String(detail.exception_message || 'Execution failed').slice(0, 500);
                    return finish(`Error: ${node} — ${reason}`);
                }
                if (event.type === 'executing' && detail.node === null) {
                    terminal = true;
                    void check();
                    return;
                }
            }
            if (event?.type === 'progress' || event?.type === 'progress_state') {
                progress(event);
                if (!terminal) arm();
            }
        }

        socket.on('message', message);
        socket.on('close', closed);
        socket.on('error', failed);
        if (signal?.aborted) return cancelled();
        signal?.addEventListener('abort', cancelled, { once: true });
        void check();
    });
}
