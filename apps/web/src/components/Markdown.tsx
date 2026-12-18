import React from 'react';

interface Segment {
  type: 'code' | 'text';
  lang?: string;
  content: string;
}

function splitCodeBlocks(input: string): Segment[] {
  const out: Segment[] = [];
  const re = /```([a-zA-Z0-9_+-]*)\n?([\s\S]*?)```/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(input)) !== null) {
    if (m.index > last) {
      out.push({ type: 'text', content: input.slice(last, m.index) });
    }
    out.push({ type: 'code', lang: m[1] || undefined, content: m[2]!.replace(/\n$/, '') });
    last = m.index + m[0].length;
  }
  if (last < input.length) {
    out.push({ type: 'text', content: input.slice(last) });
  }
  return out;
}

function renderInline(line: string, keyPrefix: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const tokenRe = /(`[^`]+`|\*\*[^*]+\*\*|https?:\/\/[^\s)]+|@[a-z0-9][a-z0-9._-]{1,31}\b)/gi;
  let last = 0;
  let idx = 0;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(line)) !== null) {
    if (m.index > last) {
      parts.push(line.slice(last, m.index));
    }
    const tok = m[0];
    const k = `${keyPrefix}-${idx++}`;
    if (tok.startsWith('`') && tok.endsWith('`')) {
      parts.push(
        <code key={k} className="rounded bg-black/[0.06] px-1.5 py-0.5 font-mono text-[0.85em]">
          {tok.slice(1, -1)}
        </code>,
      );
    } else if (tok.startsWith('**') && tok.endsWith('**')) {
      parts.push(<strong key={k} className="font-semibold">{tok.slice(2, -2)}</strong>);
    } else if (tok.startsWith('http://') || tok.startsWith('https://')) {
      parts.push(
        <a key={k} href={tok} target="_blank" rel="noreferrer" className="underline decoration-current/40 underline-offset-2 hover:decoration-current">
          {tok}
        </a>,
      );
    } else if (tok.startsWith('@')) {
      parts.push(
        <span key={k} className="font-medium text-[#0071e3]">
          {tok}
        </span>,
      );
    }
    last = m.index + tok.length;
  }
  if (last < line.length) {
    parts.push(line.slice(last));
  }
  return parts;
}

export function Markdown({ content, inverted = false }: { content: string; inverted?: boolean }) {
  const segments = splitCodeBlocks(content);
  return (
    <div className="space-y-2 text-[14px] leading-[1.52] break-words">
      {segments.map((seg, si) => {
        if (seg.type === 'code') {
          return (
            <pre
              key={si}
              className="overflow-x-auto rounded-xl bg-[#111114] px-3.5 py-3 font-mono text-[12.5px] leading-[1.55] text-[#f4f4f6] shadow-xs"
            >
              <code>{seg.content}</code>
            </pre>
          );
        }
        const lines = seg.content.split('\n');
        return (
          <div key={si} className="space-y-1">
            {lines.map((line, li) => {
              const trimmed = line.trim();
              if (!trimmed) return <div key={li} className="h-1" />;
              if (trimmed.startsWith('### ')) {
                return <div key={li} className="pt-1 text-[13.5px] font-semibold">{renderInline(trimmed.slice(4), `${si}-${li}`)}</div>;
              }
              if (trimmed.startsWith('## ') || trimmed.startsWith('# ')) {
                const text = trimmed.replace(/^#+\s+/, '');
                return <div key={li} className="pt-1 text-[14.5px] font-semibold tracking-tight">{renderInline(text, `${si}-${li}`)}</div>;
              }
              if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
                return (
                  <div key={li} className="flex gap-2 pl-1">
                    <span className={inverted ? 'text-white/60' : 'text-zinc-400'}>•</span>
                    <span>{renderInline(trimmed.slice(2), `${si}-${li}`)}</span>
                  </div>
                );
              }
              return <p key={li}>{renderInline(line, `${si}-${li}`)}</p>;
            })}
          </div>
        );
      })}
    </div>
  );
}
