import { createServer } from 'node:http';
import { once } from 'node:events';
import { WebSocketServer } from 'ws';

// Listen on an ephemeral loopback port only. The fixture never reads files or
// runs the submitted graph. Each caller controls when its own result is ready.
export async function mockComfy() {
    const imageName = '灯 火 + green & blue #23.png';
    const state = {
        imageName, subfolder: 'folder&1',
        output: '29', ready: false, calls: [], graphs: [], actions: [],
        submitted: Promise.withResolvers(), read: Promise.withResolvers(), connected: Promise.withResolvers(),
    };
    const server = createServer((req, res) => {
        const bytes = [];
        req.on('data', chunk => bytes.push(chunk));
        req.on('end', async () => {
            const { pathname, searchParams } = new URL(req.url, 'http://127.0.0.1');
            const body = bytes.length ? JSON.parse(Buffer.concat(bytes)) : null;
            state.calls.push(pathname);
            function send(data, status = 200) {
                res.writeHead(status, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(data));
            }
            if (pathname === '/prompt') {
                state.graphs.push(body);
                state.id = crypto.randomUUID();
                state.submitted.resolve(state.id);
                if (state.pause) await state.pause;
                if (state.status) return send({ error: 'rejected' }, state.status);
                if (state.invalid) return res.end('invalid');
                return send({ prompt_id: state.id });
            }
            if (pathname === '/history/' + state.id) {
                state.read.resolve();
                if (!state.ready) return send({});
                const images = [{ filename: state.imageName, subfolder: state.subfolder, type: 'output' }];
                const outputs = { [state.output]: { images } };
                return send({ [state.id]: { outputs, status: state.historyStatus } });
            }
            if (pathname === '/view') {
                const ok = searchParams.get('filename') === state.imageName && searchParams.get('subfolder') === state.subfolder;
                state.validView = ok;
                if (!ok) return send({}, 400);
                return res.end(state.imageData ?? 'current-image');
            }
            if (pathname === '/api/jobs/' + state.id + '/cancel') {
                state.actions.push([pathname, body]);
                return send(state.cancelReply ?? { cancelled: true }, state.cancelStatus ?? 200);
            }
            if (pathname === '/api/jobs/' + state.id) {
                if (state.missing) return send({ error: 'Job not found' }, 404);
                return send({ id: state.id, status: 'in_progress' });
            }
            if (pathname === '/system_stats') {
                return send({ system: { comfyui_version: state.version ?? '0.49.0' } });
            }
            if (pathname === '/interrupt' || pathname === '/queue') {
                state.actions.push([pathname, body]);
                return send({});
            }
            send({}, 404);
        });
    });
    const sockets = new WebSocketServer({ server });
    sockets.once('connection', () => state.connected.resolve(true));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    state.addr = '127.0.0.1:' + server.address().port;
    state.emit = (type, data) => {
        for (const ws of sockets.clients) {
            if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type, data }));
        }
    };
    state.stop = () => {
        for (const ws of sockets.clients) ws.terminate();
        sockets.close();
        server.close();
        server.closeAllConnections();
    };
    return state;
}

export const resultImage = 'data:image/png;base64,' + Buffer.from('current-image').toString('base64');
