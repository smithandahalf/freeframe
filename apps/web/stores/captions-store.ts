import { create } from 'zustand'
import { persist } from 'zustand/middleware'

/** Whether on-screen captions are shown over the player. Remembered per browser. */
interface CaptionsState {
  showCaptions: boolean
  setShowCaptions: (on: boolean) => void
  /** Language picked for the next Transcribe; null until someone picks one. */
  transcriptLanguage: string | null
  setTranscriptLanguage: (code: string) => void
}

export const useCaptionsStore = create<CaptionsState>()(
  persist(
    (set) => ({
      showCaptions: false,
      setShowCaptions: (on) => set({ showCaptions: on }),
      transcriptLanguage: null,
      setTranscriptLanguage: (code) => set({ transcriptLanguage: code }),
    }),
    { name: 'freeframe-captions' },
  ),
)
