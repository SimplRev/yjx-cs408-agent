// adapted from the Docpro reader's KaTeX parser
function escaped(source, position) {
    let slashes = 0;
    for (let i = position - 1; i >= 0 && source[i] === '\\'; i--) slashes++;
    return slashes % 2 === 1;
}

function closingAt(source, delimiter, from) {
    let position = source.indexOf(delimiter, from);
    while (position >= 0 && escaped(source, position)) {
        position = source.indexOf(delimiter, position + delimiter.length);
    }
    return position;
}

// Skip escaped characters, verbatim text and comments when finding ungrouped scripts.
function groupBoldScripts(tex) {
    const scripts = /\\verb\*?(\S).*?\1|\\[\s\S]|%[^\n]*|([_^]\s*)(\\boldsymbol\s*\{)/g;
    const braces = /\\[\s\S]|%[^\n]*|[{}]/g;
    let result = '';
    let from = 0;
    for (let match; (match = scripts.exec(tex));) {
        if (!match[2]) continue;
        braces.lastIndex = scripts.lastIndex;
        let depth = 1;
        for (let part; (part = braces.exec(tex));) {
            if (part[0] === '{') depth++;
            if (part[0] === '}' && --depth === 0) break;
        }
        if (depth !== 0) break;
        const argumentStart = match.index + match[2].length;
        const end = braces.lastIndex;
        result += tex.slice(from, argumentStart) + '{' + tex.slice(argumentStart, end) + '}';
        from = scripts.lastIndex = end;
    }
    return result + tex.slice(from);
}

function renderFormula(katex, tex, displayMode) {
    const options = {displayMode, strict: 'ignore'};
    try {
        return katex.renderToString(tex, options);
    } catch (error) {
        if (!(error instanceof katex.ParseError)) throw error;
    }

    const flalign = displayMode
        ? /^\\begin\s*\{flalign(\*?)\}([\s\S]*)\\end\s*\{flalign\1\}$/.exec(tex)
        : null;
    const aligned = flalign
        ? '\\begin{align' + flalign[1] + '}' + flalign[2] + '\\end{align' + flalign[1] + '}'
        : tex;
    const compatible = groupBoldScripts(aligned);
    if (compatible !== tex) {
        try {
            return katex.renderToString(compatible, {...options, fleqn: Boolean(flalign)});
        } catch (error) {
            if (!(error instanceof katex.ParseError)) throw error;
        }
    }
    return katex.renderToString(tex, {...options, throwOnError: false});
}

export function installMath(md, katex) {
    md.inline.ruler.before('escape', 'course_math', (state, silent) => {
        const {src, pos} = state;
        const opener = ['$$', '\\[', '\\(', '$'].find(mark => src.startsWith(mark, pos));
        if (!opener || escaped(src, pos)) return false;
        const closer = {'\\[': '\\]', '\\(': '\\)'}[opener] ?? opener;
        const display = opener === '$$' || opener === '\\[';
        const start = pos + opener.length;
        const end = closingAt(src, closer, start);
        if (end < 0 || end + closer.length > state.posMax) return false;
        if (opener === '$' && (/\s/.test(src[start]) || /\s/.test(src[end - 1]) || /[\d$]/.test(src[end + 1] ?? ''))) return false;
        const formula = src.slice(start, end).trim();
        if (!formula) return false;
        if (!silent) state.push(display ? 'math_display' : 'math_inline', 'math', 0).content = formula;
        state.pos = end + closer.length;
        return true;
    });
    md.block.ruler.before('fence', 'course_math_block', (state, firstLine, lastLine, silent) => {
        if (state.sCount[firstLine] - state.blkIndent >= 4) return false;
        const readLine = line => state.src.slice(state.bMarks[line] + state.tShift[line], state.eMarks[line]);
        const first = readLine(firstLine);
        const opener = ['$$', '\\['].find(mark => first.startsWith(mark));
        if (!opener) return false;
        const closer = opener === '$$' ? '$$' : '\\]';
        const parts = [];
        for (let line = firstLine; line < lastLine; line++) {
            const text = line === firstLine ? first.slice(opener.length) : readLine(line);
            const end = closingAt(text, closer, 0);
            if (end < 0) {
                parts.push(text);
                continue;
            }
            if (text.slice(end + closer.length).trim()) return false;
            const formula = [...parts, text.slice(0, end)].join('\n').trim();
            if (!formula) return false;
            if (silent) return true;
            const token = state.push('math_display', 'math', 0);
            token.block = true;
            token.content = formula;
            state.line = line + 1;
            return true;
        }
        return false;
    }, {alt: ['paragraph', 'reference', 'blockquote', 'list']});
    for (const kind of ['math_inline', 'math_display']) {
        md.renderer.rules[kind] = (tokens, index) => renderFormula(katex, tokens[index].content, kind === 'math_display');
    }
}
