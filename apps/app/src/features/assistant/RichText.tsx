// Tiny renderer for the assistant's answers: paragraphs, „- “ lists and **bold** (no HTML, no links, no tables).
import { Fragment } from 'react'
import type { ReactNode } from 'react'

function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
    part.startsWith('**') && part.endsWith('**') && part.length > 4 ? <b key={i}>{part.slice(2, -2)}</b> : <Fragment key={i}>{part}</Fragment>,
  )
}

export function RichText({ text }: { text: string }) {
  const blocks: ReactNode[] = []
  let list: string[] = []
  let para: string[] = []
  const flushList = () => {
    if (list.length) blocks.push(<ul key={blocks.length} className="m-0 flex list-disc flex-col gap-0.5 pl-5">{list.map((l, i) => <li key={i}>{inline(l)}</li>)}</ul>)
    list = []
  }
  const flushPara = () => {
    if (para.length) blocks.push(<div key={blocks.length}>{para.map((l, i) => <Fragment key={i}>{i > 0 && <br />}{inline(l)}</Fragment>)}</div>)
    para = []
  }
  for (const line of text.split('\n')) {
    const item = /^\s*[-*•]\s+(.*)$/.exec(line)
    if (item) {
      flushPara()
      list.push(item[1]!)
    } else if (line.trim() === '') {
      flushList()
      flushPara()
    } else {
      flushList()
      para.push(line.replace(/^#+\s+/, ''))
    }
  }
  flushList()
  flushPara()
  return <>{blocks}</>
}
