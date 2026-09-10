import { create } from 'zustand'

interface UpdateDialogState {
  open: boolean
  notesOnly: boolean
  show(notesOnly?: boolean): void
  close(): void
}

export const useUpdateDialog = create<UpdateDialogState>(set => ({
  open: false,
  notesOnly: false,
  show: (notesOnly = false) => set({ open: true, notesOnly }),
  close: () => set({ open: false }),
}))
