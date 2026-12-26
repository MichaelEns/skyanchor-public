import {type ReadingFeed, type ReadingPlace} from './domain'

export function useReadingPlace(_options: {
  did: string | undefined
  feed?: ReadingFeed
  scope: string
  enabled: boolean
  headerOffset: number
  keys: string[]
  save: (place: ReadingPlace) => void
  onJump?: (place: ReadingPlace) => void
  onRead?: () => void
  ensureKeyMounted?: (key: string) => boolean
  onPreserveAnchor?: (key: string | undefined) => void
  onUserScroll?: () => void
}) {
  return {
    notice: '',
    saveError: '',
    capture: (): ReadingPlace | undefined => undefined,
    snapshot: (_options?: {
      forUserAction?: boolean
    }): ReadingPlace | undefined => undefined,
    preserve: (_place: ReadingPlace, update: () => void) => update(),
    abandonTarget: (update: () => void) => update(),
    setTarget: async (
      _place: ReadingPlace | undefined,
      _exact = false,
      _signal?: AbortSignal,
    ): Promise<void> => {},
  }
}
