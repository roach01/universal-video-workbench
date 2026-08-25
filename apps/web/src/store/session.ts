import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

interface SessionState {
  accessToken: string | null;
  currentProjectId: string | null;
  setAccessToken: (accessToken: string | null) => void;
  setCurrentProjectId: (projectId: string | null) => void;
  clear: () => void;
}

export const useSessionStore = create<SessionState>()(persist((set) => ({
  accessToken: null,
  currentProjectId: null,
  setAccessToken: (accessToken) => set({ accessToken }),
  setCurrentProjectId: (currentProjectId) => set({ currentProjectId }),
  clear: () => set({ accessToken: null, currentProjectId: null }),
}), {
  name: 'uvb-session',
  storage: createJSONStorage(() => localStorage),
  partialize: (state) => ({ accessToken: state.accessToken, currentProjectId: state.currentProjectId }),
}));
