const prefix = './api/v1';

async function request(path, method = 'GET', body) {
    const response = await fetch(prefix + path, {
        method,
        credentials: 'omit',
        headers: body ? {'Content-Type': 'application/json'} : undefined,
        body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw Object.assign(new Error(typeof error.detail === 'string' ? error.detail : '课程服务暂时无法处理请求。'),
            {status: response.status});
    }
    return response;
}

async function json(path, method, body) {
    return (await request(path, method, body)).json();
}

export const api = {
    threads: () => json('/chat-threads'),
    create: mode => json('/chat-threads', 'POST', {mode, title: '新会话'}),
    rename: (id, title) => json('/chat-threads/' + id, 'PATCH', {title}),
    remove: id => request('/chat-threads/' + id, 'DELETE'),
    history: id => json('/chat-threads/' + id + '/messages'),
    plans: () => json('/study-plans'),
};

export async function streamTurn(thread_id, action, receive) {
    const response = await request('/chat', 'POST', {thread_id, ...action});
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let done = false;
    function event(block) {
        let name, lines = [];
        for (const line of block.split(/\r?\n/)) {
            if (line.startsWith('event:')) name = line.slice(6).trim();
            if (line.startsWith('data:')) lines.push(line.slice(5).replace(/^ /, ''));
        }
        if (!name || !lines.length) return;
        const raw = lines.join('\n');
        if (name === 'done') {
            done = true;
        } else if (name === 'error') {
            throw new Error(JSON.parse(raw).message);
        } else {
            receive(name, JSON.parse(raw));
        }
    }
    try {
        while (true) {
            const read = await reader.read();
            if (read.done) break;
            buffer += decoder.decode(read.value, {stream: true});
            const blocks = buffer.split(/\r?\n\r?\n/);
            buffer = blocks.pop() ?? '';
            blocks.forEach(event);
        }
        if (buffer.trim()) event(buffer);
        if (!done) throw new Error('连接中断，可重新打开会话查看后端处理结果。');
    } finally {
        reader.releaseLock();
    }
}
