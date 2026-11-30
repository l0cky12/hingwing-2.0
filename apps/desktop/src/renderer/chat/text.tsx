import { fieldId, parseMarkdown, proseLeaves, type Block, type Inline, type Phrase, type ProseLeaf } from '@highwing/thread'
import { createContext, Fragment, useContext, useMemo, type ReactNode } from 'react'
import { isWebLink, isWebPage } from '../../ipc-contract'
import { Code } from './Code'
import { Diagram } from './Diagram'
import { diagramFor } from './diagrams'
import { Formula } from './Formula'
import { HtmlPreview } from './HtmlPreview'
import { baseName } from './FilePath'
import { ImageSessionContext, ThreadImage } from './Image'
import { WebLink } from './WebLink'

export const MentionHandles = createContext<ReadonlySet<string> | null>(null)
export const TypesetMath = createContext(true)

/** `_MENTION_RE` (gateway/hosted_room_discussion.py:43), so a word is set apart exactly when Hermes would route on it. */
const MENTION = /@([A-Za-z0-9][A-Za-z0-9._:-]*)/g

function Words({ text }: { readonly text: string }) {
  const handles = useContext(MentionHandles)
  if (handles === null) return text
  const parts: ReactNode[] = []
  let from = 0
  for (const { 0: word, 1: handle = '', index } of text.matchAll(MENTION)) {
    if (!handles.has(handle.toLowerCase())) continue
    parts.push(text.slice(from, index), <span key={index} className="mention">{word}</span>)
    from = index + word.length
  }
  parts.push(text.slice(from))
  return parts
}

function MathText({ tex, display }: { readonly tex: string; readonly display: boolean }) {
  if (useContext(TypesetMath)) return <Formula tex={tex} display={display} />
  const fence = display ? '$$' : '$'
  return <span className="tex" data-find-text={tex}>{fence}{tex}{fence}</span>
}

export function PhraseText({ words }: { readonly words: Phrase }) {
  return words.map((piece, index) => (piece.t === 'code' ? <code key={index}>{piece.v}</code> : <Fragment key={index}>{piece.v}</Fragment>))
}

function inline(nodes: readonly Inline[]): ReactNode[] {
  return nodes.map((node, index) => {
    switch (node.t) {
      case 'text': return <Words key={index} text={node.v} />
      case 'code': return <code key={index}>{node.v}</code>
      case 'strong': return <strong key={index}>{inline(node.children)}</strong>
      case 'em': return <em key={index}>{inline(node.children)}</em>
      case 'del': return <del key={index}>{inline(node.children)}</del>
      case 'break': return <br key={index} />
      case 'math': return <MathText key={index} tex={node.tex} display={node.display} />
      case 'image': return <ThreadImage key={index} request={{ kind: 'web', url: node.src }} alt={node.alt} />
      case 'link':
        if (isWebPage(node.href)) return <WebLink key={index} href={node.href}>{inline(node.children)}</WebLink>
        return isWebLink(node.href)
          ? <a key={index} href={node.href} target="_blank" rel="noreferrer">{inline(node.children)}</a>
          : <Fragment key={index}>{inline(node.children)}</Fragment>
      default: return node satisfies never
    }
  })
}

function MediaLine({ path, streaming }: { readonly path: string; readonly streaming: boolean }) {
  const sessionId = useContext(ImageSessionContext)
  if (streaming) return <span className="pic-slot" aria-busy="true" />
  if (sessionId === null) return <p>MEDIA:{path}</p>
  return (
    <div className="media-line" title={path}>
      <ThreadImage request={{ kind: 'media', sessionId, path }} alt={baseName(path)} />
    </div>
  )
}

const HEADING = { 1: 'h1', 2: 'h2', 3: 'h3', 4: 'h4', 5: 'h5', 6: 'h6' } as const

type FindIds = ReadonlyMap<ProseLeaf, string>

function item(blocks: readonly Block[], index: number, tail: ReactNode, ids: FindIds) {
  const [only] = blocks
  if (only === undefined) return <li key={index}>{tail}</li>
  return blocks.length === 1 && only.kind === 'paragraph'
    ? <li key={index} data-find={ids.get(only.inline)}>{inline(only.inline)}{tail}</li>
    : <li key={index}>{blockList(blocks, tail, ids)}</li>
}

function cells(row: readonly (readonly Inline[])[], align: Extract<Block, { kind: 'table' }>['align'], ids: FindIds, Cell: 'th' | 'td') {
  return row.map((cell, column) => <Cell key={column} data-find={ids.get(cell)} style={{ textAlign: align[column] ?? undefined }}>{inline(cell)}</Cell>)
}

/** `tail` is the streaming caret, drawn inside the deepest last element that holds text. */
function block(node: Block, key: number, tail: ReactNode, ids: FindIds): ReactNode {
  switch (node.kind) {
    case 'paragraph': return <p key={key} data-find={ids.get(node.inline)}>{inline(node.inline)}{tail}</p>
    case 'heading': {
      const Heading = HEADING[node.level]
      return <Heading key={key} data-find={ids.get(node.inline)}>{inline(node.inline)}{tail}</Heading>
    }
    case 'list': {
      const items = node.items.map((blocks, index) => item(blocks, index, index === node.items.length - 1 ? tail : null, ids))
      return node.ordered ? <ol key={key} start={node.start}>{items}</ol> : <ul key={key}>{items}</ul>
    }
    case 'quote': return <blockquote key={key}>{blockList(node.blocks, tail, ids)}</blockquote>
    case 'code':
      if (!node.open && node.preview === 'html') return <Fragment key={key}><HtmlPreview node={node} findId={ids.get(node)} />{tail}</Fragment>
      return node.open || diagramFor(node.lang) === null
        ? <Code key={key} node={node} caret={tail} findId={ids.get(node)} />
        : <Fragment key={key}><Diagram node={node} findId={ids.get(node)} />{tail}</Fragment>
    case 'table':
      return (
        <Fragment key={key}>
          <div className="table" role="region" aria-label="Table" tabIndex={0}>
            <table>
              <thead><tr>{cells(node.head, node.align, ids, 'th')}</tr></thead>
              <tbody>{node.rows.map((row, index) => <tr key={index}>{cells(row, node.align, ids, 'td')}</tr>)}</tbody>
            </table>
          </div>
          {tail}
        </Fragment>
      )
    case 'rule': return <Fragment key={key}><hr />{tail}</Fragment>
    case 'media': return <Fragment key={key}><MediaLine path={node.path} streaming={tail !== null} />{tail}</Fragment>
    default: return node satisfies never
  }
}

function blockList(blocks: readonly Block[], tail: ReactNode, ids: FindIds): ReactNode[] {
  return blocks.map((node, index) => block(node, index, index === blocks.length - 1 ? tail : null, ids))
}

interface MarkdownProps {
  readonly source: string
  readonly caret: boolean
  readonly nodeKey: string
}

export function Markdown({ source, caret, nodeKey }: MarkdownProps) {
  const blocks = useMemo(() => parseMarkdown(source), [source])
  const ids = useMemo(() => new Map(proseLeaves(blocks).map((leaf, index) => [leaf, fieldId(nodeKey, `block ${index}`)])), [blocks, nodeKey])
  return blockList(blocks, caret ? <span className="caret" /> : null, ids)
}
