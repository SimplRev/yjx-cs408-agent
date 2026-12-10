import React, {useEffect, useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ArrowLeftOutlined, DeleteOutlined, EditOutlined, MessageOutlined, PlusOutlined, RobotOutlined} from '@ant-design/icons';
import {MarkdownMessage} from './MarkdownMessage';
import {api, streamTurn} from './services';

const hasReader = __HAS_READER__;
const modeNames = {note: '资料问答', exam: '真题检索'};
const suggestions = {
    note: ['循环队列怎么判断队满？', '二叉树的三种遍历有什么区别？'],
    exam: ['找两道二叉树遍历真题', '找 2023 年关于排序的真题'],
};
const offline = location.protocol === 'file:';
const embedded = window.parent !== window && new URLSearchParams(location.search).get('embedded') === '1';

function localAgentHash(mode, thread) {
    const params = new URLSearchParams({mode});
    if (thread) params.set('thread', thread);
    return '#?' + params;
}

function loadWorkspace() {
    return {mode: 'note', groups: {note: {threads: [], activeId: null}, exam: {threads: [], activeId: null}}};
}

function threadView(thread) {
    return {...thread, createdAt: Date.parse(thread.created_at), messages: []};
}

const threadTime = new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
});

function sourceUrl(source) {
    if (source?.sourceType !== 'pdf') return undefined;
    return './' + source.pdf.split('/').map(encodeURIComponent).join('/') + '#page=' + source.page;
}

function ExactQuestion({exam, onSource}) {
    return <article className="exam-card">
        <h3>{exam.year} 年 408 · 第 {exam.number} 题</h3>
        <p>{exam.topic}</p>
        {exam.images.map((image, index) =>
            <a href={image} target="_blank" rel="noreferrer" key={image} className="exam-image">
                <img src={image} alt={`${exam.year} 年第 ${exam.number} 题原卷切片 ${index + 1}`} />
            </a>)}
        <div className="exam-links">
            <PdfLink source={{...exam, pdf: exam.paper}} onSource={onSource}>查看原卷 · 第 {exam.page} 页</PdfLink>
            <a href={exam.origin} target="_blank" rel="noreferrer">来源 ↗</a>
        </div>
    </article>;
}

function PdfLink({source, onSource, children}) {
    return <a href={sourceUrl(source)} target="_blank" rel="noreferrer" onClick={event => {
        if (!hasReader || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        onSource(source);
    }}>{children}</a>;
}

function Message({message, onSource, streaming = false}) {
    if (message.role === 'user') return <div className="chat-message chat-message--user"><div>{message.text}</div></div>;
    const sources = message.sources ?? [];
    const references = sources.map((_, i) => ({sourceId: 'S' + (i + 1), number: i + 1}));
    return <div className="chat-message chat-message--assistant"><div>
        {message.text && <MarkdownMessage content={message.text} sourceRefs={references}
            onSourceClick={sourceId => onSource(sources[Number(sourceId.slice(1)) - 1])} />}
        {message.exams?.map(exam => <ExactQuestion exam={exam} onSource={onSource} key={exam.id} />)}
        {sources.length > 0 && !streaming && <div className="source-list">
            <strong>检索到的 PDF 讲义片段</strong>
            {sources.map((source, index) => <details key={source.id}>
                <summary>[{index + 1}] {source.title} · 第 {source.page} 页 · {source.section}</summary>
                <div className="source-excerpt"><MarkdownMessage content={source.content} pdfExcerpt /></div>
                <PdfLink source={source} onSource={onSource}>查看原 PDF · 第 {source.page} 页</PdfLink>
            </details>)}
        </div>}
    </div></div>;
}

function ConversationDialog({action, onCancel, onConfirm}) {
    const ref = useRef(null);
    const [title, setTitle] = useState(action.thread.title);
    const rename = action.kind === 'rename';
    useEffect(() => { ref.current.showModal(); }, []);
    return <dialog className="thread-dialog" ref={ref} aria-labelledby="thread-dialog-title" onCancel={onCancel}>
        <form onSubmit={event => {event.preventDefault(); onConfirm(title.trim());}}>
            <h2 id="thread-dialog-title">{rename ? '重命名会话' : '删除会话'}</h2>
            {rename
                ? <label>会话名称<input autoFocus value={title} maxLength={80} onChange={event => setTitle(event.target.value)} /></label>
                : <p>确定删除「{action.thread.title}」及其中的聊天记录？</p>}
            <div className="dialog-actions">
                <button className="secondary-button" type="button" onClick={onCancel} autoFocus={!rename}>取消</button>
                <button className={rename ? 'primary-button' : 'danger-button'} disabled={rename && !title.trim()} type="submit">
                    {rename ? '保存' : '删除'}
                </button>
            </div>
        </form>
    </dialog>;
}

function PlanCard({plan, onSource}) {
    return <article className="plan-card">
        <strong>{plan.title}</strong>
        <ol>{plan.steps.map((step, index) => <li key={index}>第 {step.day} 天 · {step.task}</li>)}</ol>
        {plan.sources?.map(source => <div key={source.id}>
            <PdfLink source={source} onSource={onSource}>{source.title} · 第 {source.page} 页</PdfLink>
        </div>)}
    </article>;
}

function App() {
    const [workspace, setWorkspace] = useState(loadWorkspace);
    const [pdfSideBySide, setPdfSideBySide] = useState(false);
    const [problem, setProblem] = useState('');
    const [planList, setPlanList] = useState(null);
    const opening = useRef(false);
    const modeButtons = useRef({});
    const [input, setInput] = useState('');
    const [action, setAction] = useState(null);
    const [pending, setPending] = useState({});
    const [errors, setErrors] = useState({});
    const inFlight = useRef(new Set());
    const scrollRef = useRef(null);
    const stickToBottom = useRef(true);
    const {mode} = workspace;
    const group = workspace.groups[mode];
    const threads = [...group.threads].sort((a, b) => b.createdAt - a.createdAt);
    const active = threads.find(thread => thread.id === group.activeId);
    const answer = active && pending[active.id];
    const busy = Boolean(active && answer);
    const messages = active?.messages ?? [];
    const back = new URLSearchParams(location.search).get('back');
    const backHref = './index.html' + (back?.startsWith('#/') ? back : '');

    useEffect(() => {
        function applyLocation(next, thread) {
            setWorkspace(current => {
                const group = current.groups[next];
                const activeId = thread || null;
                if (next === current.mode && group.activeId === activeId) return current;
                return {...current, mode: next, groups: {...current.groups, [next]: {...group, activeId}}};
            });
        }
        function receive(event) {
            if (event.source !== window.parent || event.data?.type !== 'cs408:location') return;
            setPdfSideBySide(event.data.pdfSideBySide === true);
            applyLocation(event.data.mode, event.data.thread);
        }
        function readStandalone() {
            const params = new URLSearchParams(location.hash.slice(2));
            applyLocation(params.get('mode') === 'exam' ? 'exam' : 'note', params.get('thread'));
        }
        if (!embedded && !location.hash) {
            const prior = loadWorkspace();
            history.replaceState(null, '', localAgentHash(prior.mode, prior.groups[prior.mode].activeId));
        }
        if (!embedded) readStandalone();
        addEventListener(embedded ? 'message' : 'popstate', embedded ? receive : readStandalone);
        return () => removeEventListener(embedded ? 'message' : 'popstate', embedded ? receive : readStandalone);
    }, []);
    useEffect(() => {
        setInput('');
        setAction(null);
        stickToBottom.current = true;
    }, [mode, active?.id]);
    useEffect(() => {
        if (offline) return;
        let canceled = false;
        api.threads().then(rows => {
            if (canceled) return;
            setWorkspace(current => ({
                ...current,
                groups: Object.fromEntries(Object.keys(modeNames).map(key => [key, {
                    ...current.groups[key],
                    threads: rows.filter(row => row.mode === key).map(threadView),
                }])),
            }));
        }).catch(failure => setProblem(failure.message));
        return () => {canceled = true;};
    }, []);
    useEffect(() => {
        if (offline || !group.activeId) return;
        const id = group.activeId;
        let canceled = false;
        let wait;
        async function refresh() {
            try {
                const result = await api.history(id);
                if (canceled) return;
                updateThread(mode, id, thread => ({...thread, ...result.thread, messages: result.messages, interrupt: result.interrupt}));
                if (result.running && !inFlight.current.has(id)) wait = setTimeout(refresh, 1000);
            } catch (failure) {
                if (!canceled && failure.status !== 404) setProblem(failure.message);
            }
        }
        refresh();
        return () => {canceled = true; clearTimeout(wait);};
    }, [mode, group.activeId, active?.id]);
    useEffect(() => {
        const scroller = scrollRef.current;
        if (scroller && stickToBottom.current) scroller.scrollTop = scroller.scrollHeight;
    }, [active, answer]);

    function changeGroup(targetMode, update) {
        setWorkspace(current => ({
            ...current,
            groups: {...current.groups, [targetMode]: update(current.groups[targetMode])},
        }));
    }

    function updateThread(targetMode, id, update) {
        changeGroup(targetMode, current => ({
            ...current, threads: current.threads.map(thread => thread.id === id ? update(thread) : thread),
        }));
    }

    function recordLocation(next, thread) {
        if (embedded) window.parent.postMessage({type: 'cs408:location', mode: next, thread}, '*');
        else {
            const hash = localAgentHash(next, thread);
            if (location.hash !== hash) history.pushState(null, '', hash);
        }
    }

    async function createThread() {
        const thread = threadView(await api.create(mode));
        changeGroup(mode, current => ({activeId: thread.id, threads: [thread, ...current.threads]}));
        recordLocation(mode, thread.id);
        return thread;
    }

    function selectThread(id) {
        setInput('');
        changeGroup(mode, current => ({...current, activeId: id}));
        recordLocation(mode, id);
    }

    function chooseMode(next) {
        if (next === mode) return;
        setInput('');
        setWorkspace(current => ({...current, mode: next}));
        recordLocation(next, workspace.groups[next].activeId);
    }

    async function confirmAction(title) {
        const {id} = action.thread;
        try {
            if (action.kind === 'rename') {
                if (!title) return;
                const saved = await api.rename(id, title);
                updateThread(mode, id, thread => ({...thread, title: saved.title}));
            } else {
                await api.remove(id);
                const remaining = group.threads.filter(thread => thread.id !== id);
                const selected = active?.id === id ? remaining[0]?.id ?? null : group.activeId;
                changeGroup(mode, current => ({threads: remaining, activeId: selected}));
                if (active?.id === id) recordLocation(mode, selected);
            }
            setAction(null);
        } catch (failure) {
            setProblem(failure.message);
        }
    }

    async function runTurn(action, thread) {
        let target = thread;
        if (!target) {
            if (opening.current) return;
            opening.current = true;
            try {target = await createThread();}
            catch (failure) {setProblem(failure.message); return;}
            finally {opening.current = false;}
        }
        if (inFlight.current.has(target.id)) return;
        const targetMode = mode;
        try {
            const {id} = target;
            inFlight.current.add(id);
            stickToBottom.current = true;
            setInput('');
            setErrors(previous => ({...previous, [id]: ''}));
            if (action.message) {
                updateThread(targetMode, id, current => ({...current,
                    title: current.title === '新会话' ? Array.from(action.message).slice(0, 24).join('') : current.title,
                    messages: [...current.messages, {role: 'user', text: action.message}],
                }));
            }
            let reply = {role: 'assistant', text: '', status: '正在处理…'};
            setPending(previous => ({...previous, [id]: reply}));
            await streamTurn(id, action, (event, data) => {
                if (event === 'message') reply = {...reply, text: reply.text + data};
                if (event === 'additional_info') reply = {...reply, ...data};
                if (event === 'interrupt') updateThread(targetMode, id, current => ({...current, interrupt: data}));
                setPending(previous => ({...previous, [id]: reply}));
            });
        } catch (failure) {
            setErrors(previous => ({...previous, [target.id]: failure.message}));
        } finally {
            try {
                const result = await api.history(target.id);
                updateThread(targetMode, target.id, current => ({...current, ...result.thread,
                    messages: result.messages, interrupt: result.interrupt}));
            } catch (failure) {setProblem(failure.message);}
            inFlight.current.delete(target.id);
            setPending(previous => {
                const next = {...previous};
                delete next[target.id];
                return next;
            });
        }
    }

    function send(value = input) {
        const question = value.trim();
        if (question && !active?.interrupt) void runTurn({message: question}, active);
    }

    function onSource(source) {
        const href = sourceUrl(source);
        if (!href) return;
        if (embedded) {
            window.parent.postMessage({type: 'cs408:source', pdf: source.pdf, page: source.page}, '*');
        } else if (hasReader) {
            const params = new URLSearchParams(localAgentHash(mode, active?.id).slice(2));
            params.set('view', 'split');
            params.set('pdf', source.pdf);
            params.set('page', source.page);
            location.href = './index.html#/?' + params;
        } else {
            window.open(href, '_blank', 'noopener,noreferrer');
        }
    }

    const readerFooter = hasReader && <footer className="reader-return-footer">
        <a className="reader-return-link" href={backHref} onClick={event => {
            if (!embedded || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            window.parent.postMessage({type: 'cs408:return'}, '*');
        }}><ArrowLeftOutlined aria-hidden="true" /> 返回讲义</a>
    </footer>;

    return <div className="advisor-page" data-pdf-side={pdfSideBySide || undefined}>
        <header className="advisor-header">
            <div className="advisor-brand">
                <span className="brand-mark" aria-hidden="true"><RobotOutlined aria-hidden="true" /></span>
                <span><strong>408 数据结构</strong><small>智能体</small></span>
            </div>
            <div className="header-actions">
                {!offline && <button className="secondary-button" type="button" onClick={() => api.plans().then(setPlanList).catch(error => setProblem(error.message))}>学习计划</button>}
                <button className="secondary-button default-user-badge" type="button" disabled>默认用户</button>
            </div>
        </header>
        {problem && <p className="chat-error" role="alert">{problem}<button type="button" onClick={() => setProblem('')}>关闭</button></p>}
        {offline ? <>
            <div className="info-card">
                <h1>对话需要本机服务</h1><p>启动本机课程后端后，即可打开助教。</p>
                <a href="http://127.0.0.1:8102/assistant.html" target="_blank" rel="noreferrer">打开本机助教</a>
            </div>
            {readerFooter}
        </> :
        <main className="advisor-workspace" aria-label="智能体对话">
            <section className="thread-dock" aria-label="按类型管理会话">
                <div className="thread-dock-header">
                    <div className="modes" role="tablist" aria-label="智能体模式">
                        {Object.entries(modeNames).map(([key, label]) =>
                            <button key={key} id={'mode-' + key} type="button" role="tab" aria-selected={mode === key}
                                aria-controls="mode-workspace" tabIndex={mode === key ? 0 : -1}
                                ref={node => {modeButtons.current[key] = node;}}
                                onClick={() => chooseMode(key)}
                                onKeyDown={event => {
                                    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
                                    event.preventDefault();
                                    const next = event.key === 'Home' ? 'note' : event.key === 'End' ? 'exam' : key === 'note' ? 'exam' : 'note';
                                    chooseMode(next);
                                    modeButtons.current[next]?.focus();
                                }}>{label}</button>)}
                    </div>
                </div>
                <div id="mode-workspace" role="tabpanel" aria-labelledby={'mode-' + mode}>
                    <aside id="thread-panel" className="thread-panel" aria-label={modeNames[mode] + '会话管理'}>
                <button className="primary-button new-thread" onClick={() => {setInput(''); void createThread().catch(error => setProblem(error.message));}} type="button">
                    <PlusOutlined aria-hidden="true" /> 新建会话
                </button>
                <div className="thread-list" aria-label={modeNames[mode] + '会话'}>
                    {!threads.length && <p className="no-threads">暂无会话</p>}
                    {threads.map(thread => <div key={thread.id} className={'thread-item' + (thread.id === active?.id ? ' is-active' : '')}>
                        <button className="thread-select" aria-current={thread.id === active?.id ? 'true' : undefined}
                            onClick={() => selectThread(thread.id)} type="button">
                            <MessageOutlined aria-hidden="true" /><span className="thread-text"><strong>{thread.title}</strong>
                                <small>{threadTime.format(thread.createdAt)}</small></span>
                        </button>
                        <div className="thread-actions">
                            <button title="重命名会话" aria-label={'重命名会话：' + thread.title} onClick={() => setAction({kind: 'rename', thread})} type="button"><EditOutlined aria-hidden="true" /></button>
                            <button title="删除会话" aria-label={'删除会话：' + thread.title} onClick={() => setAction({kind: 'delete', thread})} type="button"><DeleteOutlined aria-hidden="true" /></button>
                        </div>
                    </div>)}
                </div>
                    </aside>
                    {readerFooter}
                </div>
            </section>
            <section className="chat-panel" aria-label={modeNames[mode]}>
                <header className="chat-header"><h1>{active?.title ?? modeNames[mode]}</h1></header>
                <div ref={scrollRef} className="chat-scroll" aria-busy={busy} onScroll={event => {
                    const viewport = event.currentTarget;
                    stickToBottom.current = viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop < 40;
                }}>
                    {messages.length ? messages.map((message, index) =>
                        <Message key={index} message={message} onSource={onSource} />) :
                        <div className="examples">
                            <RobotOutlined aria-hidden="true" />
                            <p>{mode === 'note' ? '根据 PDF 讲义提问，点击引用可查看原页。' : '按知识点查找 2022、2023 年 408 数据结构原题。'}</p>
                            {suggestions[mode].map(example => <button type="button" onClick={() => send(example)} key={example}>{example} →</button>)}
                        </div>}
                    {answer && (answer.text ? <Message message={answer} onSource={onSource} streaming /> : <p>{answer.status}</p>)}
                    {active?.interrupt && <section className="pending-plan" aria-label="待确认学习计划">
                        <PlanCard plan={active.interrupt} onSource={onSource} />
                        {['approve', 'reject'].map(action => <button key={action} type="button"
                            className={action === 'approve' ? 'primary-button' : 'secondary-button'}
                            disabled={busy}
                            onClick={() => runTurn({decision: {id: active.interrupt.id, action}}, active)}>
                            {action === 'approve' ? '确认保存' : '取消保存'}
                        </button>)}
                    </section>}
                    {active && errors[active.id] && <p className="chat-error" role="alert">{errors[active.id]}</p>}
                </div>
                <form className="chat-composer" onSubmit={event => {event.preventDefault(); send();}}>
                    <textarea aria-label={mode === 'note' ? '输入资料问题' : '输入真题检索请求'} rows={2} value={input}
                        placeholder={mode === 'note' ? '输入数据结构问题…' : '输入要查找的知识点…'} maxLength={600}
                        onChange={event => setInput(event.target.value)}
                        onKeyDown={event => {
                            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                                event.preventDefault();
                                send();
                            }
                        }}
                    />
                    <button className="primary-button" type="submit" disabled={busy || Boolean(active?.interrupt) || !input.trim()}>{busy ? '处理中' : '发送'}</button>
                </form>
            </section>
        </main>}
        {planList && <div className="plans-overlay" role="dialog" aria-modal="true" aria-label="学习计划历史">
            <div className="info-card">
                <button className="secondary-button" type="button" onClick={() => setPlanList(null)}>关闭</button>
                <h1>已保存的学习计划</h1>
                {planList.length ? planList.map(item => <PlanCard key={item.id} plan={item.payload} onSource={onSource} />) : <p>暂无计划</p>}
            </div>
        </div>}
        {action && <ConversationDialog key={action.thread.id + action.kind} action={action}
            onCancel={() => setAction(null)} onConfirm={confirmAction} />}
    </div>;
}
createRoot(document.getElementById('root')).render(<App />);
