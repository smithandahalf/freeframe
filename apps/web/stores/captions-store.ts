import { create } from 'zustand'
import { persist } from 'zustand/middleware'

/** Whether on-screen captions are shown over the player. Remembered per browser. */
interface CaptionsState {
  showCaptions: boolean
  setShowCaptions: (on: boolean) => void
}

export const useCaptionsStore = create<CaptionsState>()(
  persist(
    (set) => ({
      showCaptions: false,
      setShowCaptions: (on) => set({ showCaptions: on }),
    }),
    { name: 'freeframe-captions' },
  ),
)
