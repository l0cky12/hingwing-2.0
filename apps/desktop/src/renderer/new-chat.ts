import { shownBot, type OpenChat } from '@highwing/hermes/domain'
import type { WindowCommand } from '../ipc-contract'

export const newChatIn = (open: OpenChat | undefined, draftId: string): Extract<WindowCommand, { readonly do: 'open' }> =>
  ({ do: 'open', ref: { kind: 'new', bot: shownBot(open), draftId } })
