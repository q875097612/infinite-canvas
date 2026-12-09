import { create } from "zustand";

import type { SessionUser } from "../services/auth/client";

/**
 * 当前登录用户。只放在内存里：真实登录态在服务端签发的 HttpOnly cookie，
 * 这里只是给界面显示用的缓存，刷新后由启动流程重新拉取。
 */
type AuthStore = {
    user: SessionUser | null;
    setUser: (user: SessionUser | null) => void;
};

export const useAuthStore = create<AuthStore>()((set) => ({
    user: null,
    setUser: (user) => set({ user }),
}));
