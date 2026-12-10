"""Thread endpoints and SSE adapter shared by both course modes."""
import asyncio
from collections.abc import AsyncIterator
import logging
import json
from typing import Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import StreamingResponse
from langchain_core.messages import AIMessage, HumanMessage
from langgraph.types import Command
from pydantic import BaseModel, Field, model_validator

from app.database import execute, fetch_all, fetch_one
from app.graph import Context
from app.identity import DEFAULT_USER_ID

router = APIRouter(prefix="/api/v1")
log = logging.getLogger(__name__)


class Title(BaseModel):
    title: str = Field(min_length=1, max_length=80)


class NewThread(Title):
    mode: Literal["note", "exam"]


class Decision(BaseModel):
    id: UUID
    action: Literal["approve", "reject"]


class ChatRequest(BaseModel):
    thread_id: UUID
    message: str | None = Field(default=None, max_length=3000)
    decision: Decision | None = None

    @model_validator(mode="after")
    def one_action(self):
        if self.message is not None:
            self.message = self.message.strip()
        if bool(self.message) == bool(self.decision):
            raise ValueError("请提交一条消息或一个确认决定")
        return self


def graph_config(thread_id):
    return {"configurable": {"thread_id": str(thread_id)}, "recursion_limit": 28}


async def owned(request, thread_id):
    row = await fetch_one(request.app.state.pool, "SELECT * FROM chat_thread WHERE id=%s AND user_id=%s",
                          (thread_id, DEFAULT_USER_ID))
    if not row:
        raise HTTPException(404, "没有找到这个会话")
    return row


def snapshots(snapshot):
    yield snapshot
    for task in snapshot.tasks:
        if hasattr(task.state, "values") and not isinstance(task.state, dict):
            yield from snapshots(task.state)


def active_confirmation(snapshot):
    for state in snapshots(snapshot):
        for task in state.tasks:
            if task.interrupts:
                return task.interrupts[0]
    return None


def messages_of(snapshot):
    messages = {}
    for state in snapshots(snapshot):
        for message in state.values.get("messages", []):
            if isinstance(message, (AIMessage, HumanMessage)):
                messages[message.id] = {
                    "role": "assistant" if isinstance(message, AIMessage) else "user",
                    "text": message.text, **message.additional_kwargs.get("course", {}),
                }
    return list(messages.values())


@router.get("/chat-threads")
async def threads(request: Request):
    return await fetch_all(request.app.state.pool, "SELECT * FROM chat_thread WHERE user_id=%s ORDER BY updated_at DESC",
                           (DEFAULT_USER_ID,))


@router.post("/chat-threads", status_code=201)
async def create_thread(body: NewThread, request: Request):
    return await fetch_one(request.app.state.pool,
        "INSERT INTO chat_thread(id,user_id,mode,title) VALUES (%s,%s,%s,%s) RETURNING *",
        (uuid4(), DEFAULT_USER_ID, body.mode, body.title.strip() or "新会话"))


@router.patch("/chat-threads/{thread_id}")
async def rename_thread(thread_id: UUID, body: Title, request: Request):
    await owned(request, thread_id)
    return await fetch_one(request.app.state.pool,
        "UPDATE chat_thread SET title=%s WHERE id=%s AND user_id=%s RETURNING *",
        (body.title.strip() or "新会话", thread_id, DEFAULT_USER_ID))


@router.delete("/chat-threads/{thread_id}", status_code=204)
async def delete_thread(thread_id: UUID, request: Request):
    state = request.app.state
    await owned(request, thread_id)
    if thread_id in state.running:
        raise HTTPException(409, "请等本轮结束后再删除会话")
    state.running.add(thread_id)
    try:
        await state.saver.adelete_thread(str(thread_id))
        await execute(state.pool, "DELETE FROM chat_thread WHERE id=%s AND user_id=%s", (thread_id, DEFAULT_USER_ID))
    finally:
        state.running.discard(thread_id)
    return Response(status_code=204)


@router.get("/chat-threads/{thread_id}/messages")
async def history(thread_id: UUID, request: Request):
    thread = await owned(request, thread_id)
    state = request.app.state
    snapshot = await state.graph.aget_state(graph_config(thread_id), subgraphs=True)
    pending = active_confirmation(snapshot)
    return {"thread": thread, "messages": messages_of(snapshot),
            "interrupt": pending.value if pending else None, "running": thread_id in state.running}


@router.get("/study-plans")
async def plans(request: Request):
    return await fetch_all(request.app.state.pool,
        "SELECT id,payload,created_at FROM study_plan WHERE user_id=%s ORDER BY created_at DESC", (DEFAULT_USER_ID,))


@router.get("/study-plans/{plan_id}")
async def plan_item(plan_id: UUID, request: Request):
    result = await fetch_one(request.app.state.pool,
        "SELECT id,payload,created_at FROM study_plan WHERE id=%s AND user_id=%s", (plan_id, DEFAULT_USER_ID))
    if not result:
        raise HTTPException(404, "没有找到这份学习计划")
    return result


@router.post("/chat")
async def chat(body: ChatRequest, request: Request):
    tid, state = body.thread_id, request.app.state
    thread = await owned(request, tid)
    if tid in state.running:
        raise HTTPException(409, "这个会话还有一轮在处理")
    state.running.add(tid)
    config = graph_config(tid)
    try:
        snapshot = await state.graph.aget_state(config, subgraphs=True)
        pending = active_confirmation(snapshot)
        if body.decision and (not pending or str(body.decision.id) != pending.value["id"]):
            raise HTTPException(409, "当前没有这份待确认计划")
        if body.message and pending:
            raise HTTPException(409, "请先处理待确认的学习计划")
        if body.decision:
            graph_input = Command(resume={pending.id: {"action": body.decision.action}})
        else:
            graph_input = {"mode": thread["mode"], "messages": [HumanMessage(content=body.message, id=str(uuid4()))]}
            await execute(state.pool, """UPDATE chat_thread SET updated_at=now(),
                title=CASE WHEN title='新会话' THEN %s ELSE title END WHERE id=%s AND user_id=%s""",
                (body.message[:24], tid, DEFAULT_USER_ID))
    except BaseException:
        state.running.discard(tid)
        raise

    queue = asyncio.Queue()
    old_count = len(messages_of(snapshot))

    async def run_turn():
        streamed = False
        try:
            async for _, event in state.graph.astream(
                graph_input, config, context=Context(DEFAULT_USER_ID, tid), stream_mode="custom", subgraphs=True,
            ):
                if event["type"] == "message":
                    streamed = True
                queue.put_nowait(event)
            latest = await state.graph.aget_state(config, subgraphs=True)
            all_messages = messages_of(latest)
            answer = next((item for item in all_messages[old_count:] if item["role"] == "assistant"), None)
            interruption = active_confirmation(latest)
            if answer:
                if not streamed:
                    queue.put_nowait({"type": "message", "data": answer["text"]})
                info = {key: value for key, value in answer.items() if key not in {"role", "text"}}
                if info:
                    queue.put_nowait({"type": "additional_info", "data": info})
            if interruption:
                queue.put_nowait({"type": "interrupt", "data": interruption.value})
        except Exception as error:
            log.error("课程对话失败 thread=%s type=%s", tid, type(error).__name__)
            queue.put_nowait({"type": "error", "data": {"message": "本次回答未完成，请检查知识库或模型服务后重试。"}})
        finally:
            state.running.discard(tid)
            queue.put_nowait({"type": "done", "data": "[DONE]"})

    task = asyncio.create_task(run_turn())
    state.tasks.add(task)
    task.add_done_callback(state.tasks.discard)

    async def stream() -> AsyncIterator[str]:
        while True:
            try:
                event = await asyncio.wait_for(queue.get(), timeout=12)
            except TimeoutError:
                yield ": keepalive\n\n"
                continue
            yield f'event: {event["type"]}\ndata: {json.dumps(event["data"], ensure_ascii=False)}\n\n'
            if event["type"] == "done":
                break

    return StreamingResponse(stream(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})
