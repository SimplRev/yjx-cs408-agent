import hljs from 'highlight.js/lib/common';
import katex from 'katex';
import MarkdownIt from 'markdown-it';
import {installMath} from './math.mjs';
import 'highlight.js/styles/github.css';
import 'katex/dist/katex.min.css';

export interface SourceReference {
    sourceId: string;
    number: number;
}

interface MarkdownMessageProps {
    content: string;
    sourceRefs?: SourceReference[];
    onSourceClick?: (sourceId: string) => void;
    pdfExcerpt?: boolean;
}

function createRenderer(breaks: boolean) {
    const markdown = new MarkdownIt({
        html: false,
        breaks,
        highlight(code, language) {
            return language && hljs.getLanguage(language) ? hljs.highlight(code, {language}).value : '';
        },
    }).disable('image').use(installMath, katex);
    markdown.validateLink = url => /^https?:\/\//i.test(url);
    markdown.renderer.rules.link_open = (tokens, index, options, _env, renderer) => {
        tokens[index].attrSet('target', '_blank');
        tokens[index].attrSet('rel', 'noopener noreferrer');
        return renderer.renderToken(tokens, index, options);
    };
    for (const rule of ['heading_open', 'heading_close']) {
        markdown.renderer.rules[rule] = (tokens, index, options, _env, renderer) => {
            tokens[index].tag = 'h' + Math.min(Number(tokens[index].tag.slice(1)) + 2, 6);
            return renderer.renderToken(tokens, index, options);
        };
    }
    markdown.renderer.rules.table_open = () => '<div class="markdown-table-wrap"><table>';
    markdown.renderer.rules.table_close = () => '</table></div>';
    markdown.renderer.rules.text = (tokens, index, _options, env: {sourceRefs?: SourceReference[]}) => {
        const escape = markdown.utils.escapeHtml;
        const text = tokens[index].content;
        if (!env.sourceRefs?.length) return escape(text);
        for (let i = index - 1; i >= 0; i--) {
            if (tokens[i].type === 'link_close') break;
            if (tokens[i].type === 'link_open') return escape(text);
        }
        return text.split(/(\[S\d+\]|\bS\d+\b)/g).map(part => {
            const id = /^\[?(S\d+)\]?$/.exec(part)?.[1];
            const source = id && env.sourceRefs?.find(ref => ref.sourceId === id);
            return source
                ? '<button type="button" class="source-citation" data-source-id="' + id + '">[' + source.number + ']</button>'
                : escape(part);
        }).join('');
    };
    return markdown;
}

const answerMarkdown = createRenderer(false);
const excerptMarkdown = createRenderer(true);

function looksLikeCpp(line: string): boolean {
    const statement = line.trim().split(/\s*\/\//, 1)[0].trimEnd();
    if (!/^[\x20-\x7e]+$/.test(statement)) return false;
    const keyword = /^(?:int|char|bool|void|float|double|long|short|auto|struct|class|const|return|typedef)\b/;
    const expression = /^(?:[a-zA-Z_]\w*\s*(?:\[|->|\+\+|--|[+*/%&|^-]=|[=.(])|(?:\+\+|--)\s*[a-zA-Z_]\w*)/;
    return /^#\s*(?:include|define)\b/.test(statement)
        || /^(?:if|for|while|switch)\s*\(/.test(statement)
        || (/[;{}]$/.test(statement) && (keyword.test(statement) || expression.test(statement)));
}

function formatPdfExcerpt(content: string): string {
    // Keep blocks the extractor already marked. Infer code only in plain-text excerpts.
    if (/^ {0,3}(?:`{3,}|~{3,}|\$\$|\\\[)/m.test(content)) return content;
    const output: string[] = [];
    const code: string[] = [];
    const fence = '```';
    function flushCode() {
        if (code.length) output.push('', fence + 'cpp', ...code.splice(0), fence, '');
    }
    for (const line of content.replace(/\r\n/g, '\n').split('\n')) {
        if (looksLikeCpp(line) || (code.length > 0 && /^\s*(?:[{}];?\s*$|\/\/)/.test(line))) {
            code.push(line);
            continue;
        }
        flushCode();
        const labeled = /^(\p{Script=Han}[^:：]{0,15}[:：]\s*)(.+)$/u.exec(line);
        if (labeled && looksLikeCpp(labeled[2])) {
            const [label, statement] = labeled.slice(1);
            const tick = '`';
            output.push(statement.includes(tick) ? line : label + tick + statement + tick);
        } else {
            output.push(line);
        }
    }
    flushCode();
    return output.join('\n');
}

export function MarkdownMessage({content, sourceRefs, onSourceClick, pdfExcerpt = false}: MarkdownMessageProps) {
    const renderer = pdfExcerpt ? excerptMarkdown : answerMarkdown;
    const html = renderer.render(pdfExcerpt ? formatPdfExcerpt(content) : content, {sourceRefs});
    return <div className="markdown-message" dangerouslySetInnerHTML={{__html: html}} onClick={event => {
        if (!(event.target instanceof HTMLElement)) return;
        const id = event.target.closest<HTMLButtonElement>('.source-citation')?.dataset.sourceId;
        if (id) onSourceClick?.(id);
    }} />;
}
