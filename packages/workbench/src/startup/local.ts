import { initializePlugins } from "../services/plugins/runtime";
import { createHttpStorage } from "../services/storage/http";
import { initializeStorage } from "../services/storage/runtime";
import { initializeChannels } from "../services/channels/runtime";
import { createHttpChannels } from "../services/channels/http";
import { initializeModels } from "../services/api/models/runtime";
import { initializeNetwork } from "../services/network/runtime";
import { createLocalNetwork } from "../services/network/local";
import { initializeWorkspaceConfig } from "../services/workspace-config/runtime";
import { createHttpWorkspaceConfig } from "../services/workspace-config/http";
import { loadWorkspaceConfig } from "../stores/use-workspace-config-store";
import { initializeStorageInspection } from "../services/storage-inspection/runtime";
import { createHttpStorageInspection } from "../services/storage-inspection/http";

export async function startLocal() {
    // 健康门：storage 初始化只构造本地对象，但下面的配置加载都走它，所以先确认工作区可用。
    const response = await fetch("/api/storage/projects");
    if (!response.ok) throw new Error("WORKSPACE_UNAVAILABLE");
    const storage = createHttpStorage();
    initializeStorage(storage);
    initializeStorageInspection(createHttpStorageInspection());
    initializeWorkspaceConfig(createHttpWorkspaceConfig());
    initializeNetwork(createLocalNetwork(location.origin));
    initializeChannels(createHttpChannels());
    // 两个配置各自读写独立的远端文件，互不依赖；并行发出可少等一个往返
    // （经 Cloudflare 隧道时一次往返约 250ms）。
    const [{ loadChannelConfig }, { createHttpModels }, { createHttpPlugins }] = await Promise.all([
        import("../stores/use-config-store"),
        import("../services/api/models/http"),
        import("../services/plugins/http"),
    ]);
    await Promise.all([loadWorkspaceConfig(), loadChannelConfig()]);
    initializeModels(createHttpModels());
    initializePlugins(createHttpPlugins());
}
