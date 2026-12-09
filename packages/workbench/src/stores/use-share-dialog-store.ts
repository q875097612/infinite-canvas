import { create } from "zustand";

/** 项目菜单里的「分享」只需要打开一个对话框；用 store 让菜单不必把回调传进插件系统。 */
type ShareDialogState = {
    projectId: string | null;
    open: (projectId: string) => void;
    close: () => void;
};

export const useShareDialogStore = create<ShareDialogState>((set) => ({
    projectId: null,
    open: (projectId) => set({ projectId }),
    close: () => set({ projectId: null }),
}));
