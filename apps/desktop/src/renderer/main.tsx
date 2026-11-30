import { createRoot } from 'react-dom/client'
import { poppedChatOf } from '../ipc-contract'
import { App } from './App'
import { startDrafts } from './composer/drafts'
import { watchKeyBindings } from './keys'
import { PoppedOut } from './PoppedOut'
import 'katex/dist/katex.min.css'
import './styles/app.css'

void startDrafts()
watchKeyBindings(window.highwing.watch)
const popped = poppedChatOf(location.search)
createRoot(document.getElementById('root')!).render(popped === null ? <App /> : <PoppedOut chat={popped} />)
