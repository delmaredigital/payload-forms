import { Fragment, type ReactNode } from 'react'
import { isSafeUrl } from '../core/index.js'

const TOKEN = /\*\*([^*]+)\*\*|\*([^*\s][^*]*)\*|\[([^\]]+)\]\(([^()\s]+)\)/
const isLink = (url: string) => isSafeUrl(url) || /^mailto:[^\s?]+@[^\s?]+$/i.test(url) || /^tel:\+?[\d-]+$/i.test(url)

/** `**bold**`, `*italic*` and `[link](https://…)`. It only ever builds elements, never HTML. */
export function inline(text: string): ReactNode {
  const parts: ReactNode[] = []
  let rest = text
  for (let match = TOKEN.exec(rest); match; match = TOKEN.exec(rest)) {
    const [whole, bold, italic, label, url] = match
    if (match.index) parts.push(rest.slice(0, match.index))
    if (bold) parts.push(<strong>{inline(bold)}</strong>)
    else if (italic) parts.push(<em>{inline(italic)}</em>)
    // A new tab, so following a link never loses what someone typed.
    else if (isLink(url!)) parts.push(<a href={url} target="_blank" rel="noopener noreferrer">{label}</a>)
    else parts.push(whole)
    rest = rest.slice(match.index + whole.length)
  }
  if (rest) parts.push(rest)
  return parts.length === 1 && typeof parts[0] === 'string' ? parts[0] : parts.map((part, index) => <Fragment key={index}>{part}</Fragment>)
}

/** Paragraphs are split by an empty line. Lines that start with `- ` make a list. */
export function Prose({ text, id, className }: { text: string; id?: string; className?: string }) {
  if (!text.trim()) return null
  return (
    <div id={id} className={className}>
      {text.trim().split(/\n{2,}/).map((block, index) => {
        const lines = block.split('\n')
        return lines.every((line) => /^- /.test(line))
          ? <ul key={index}>{lines.map((line, at) => <li key={at}>{inline(line.slice(2))}</li>)}</ul>
          : <p key={index}>{inline(block)}</p>
      })}
    </div>
  )
}
