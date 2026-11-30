import { createRoot } from 'react-dom/client'
import { App } from './App'
import { startDrafts } from './composer/drafts'
import { watchKeyBindings } from './keys'
import 'katex/dist/katex.min.css'
import './styles/app.css'

void startDrafts()
watchKeyBindings(window.highwing.watch)
createRoot(document.getElementById('root')!).render(<App />)
