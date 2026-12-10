# 408 数据结构考研助教

用自己的资料复习数据结构：问知识点可以回到 PDF 原页，找真题可以按主题或年份检索，也可以把复习安排保存成学习计划。

这里公开的是网页和后端源码，不是课程资料包。讲义、试卷、题图、离线阅读器成品和在线演示配置不随仓库发布。

## 在本机运行

1. 准备 Node.js（含 npm）、Python 3.14 和 uv。在仓库根目录运行 `npm ci && npm run build`，生成对话网页所需的资源。
2. 进入 `agent-service/`，运行 `uv sync --locked`。仅在首次配置时，将 `.env.public.example` 复制为 `.env`；填写自己的 PostgreSQL、Milvus、DeepSeek、向量模型和重排服务配置。请使用专用数据库，服务启动时会创建数据表。
3. 将有权使用的 PDF 放到 `materials/PDF/`，准备每行一条 JSON 记录的 `rag/lecture-chunks.jsonl` 和 `rag/exam-chunks.jsonl`；没有试题时后者可为空。讲义记录示意如下，需将摘要换为对应 PDF 的真实 SHA-256 值：

   ```json
   {"kind":"note","source":{"sourceType":"pdf","pdf":"materials/PDF/01-示例.pdf","page":1,"sha256":"替换为文件摘要","title":"队列","section":"入队与出队","content":"队列从队尾加入元素，从队首取出元素。"}}
   ```

4. 在 `agent-service/` 运行 `uv run python -m scripts.index_pdf ../rag` 建立索引，再运行 `uv run uvicorn app.main:app --host 127.0.0.1 --port 8102`。打开[本机助教](http://127.0.0.1:8102/assistant.html)。

默认使用同一个本地用户，并非面向公网的多用户服务。

## 致谢与许可

感谢[黑马 Agent 课程（哔哩哔哩）](https://www.bilibili.com/video/BV1M3Ws6LEVr/)提供学习参考。本项目为独立学习实践，不是课程官方作品。原创代码采用 [MIT 许可证](LICENSE)；课程材料及第三方组件的权利归各自权利人所有。
