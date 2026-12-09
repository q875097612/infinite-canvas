import { StorageError } from "@infinite-canvas/shared/storage-data";

let error: StorageError | null = null;
const listeners = new Set<() => void>();
export function reportStorageError(reason: unknown) {
    error = reason instanceof StorageError ? reason : new StorageError("STORAGE_UNAVAILABLE");
    listeners.forEach((listener) => listener());
}
/** 通道恢复后清掉错误，否则一次抖动会让提示框一直挂着，直到用户手动关或刷新。 */
export function clearStorageError() {
    if (error === null) return;
    error = null;
    listeners.forEach((listener) => listener());
}
export function getStorageError() { return error; }
export function subscribeStorageError(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}
