// 本地服务推送通道。WebSocket 不占浏览器对同一地址的 6 个普通连接，多开页面时不会堵住其他请求。
// 断开后 3 秒重连，与原 EventSource 的默认重连间隔一致。
export function openLocalSocket(path: string, onMessage: (type: string, data: any) => void, onClose: () => void) {
    let socket: WebSocket;
    let timer: ReturnType<typeof setTimeout>;
    let closed = false;
    // 反向代理、frp/Cloudflare 隧道和家用 NAT 都会掐断空闲的长连接，这是常态不是故障。
    // 连续失败几次（约 9 秒都连不回来）才通知调用方，避免一次抖动就弹「无法读取或保存」。
    let failures = 0;
    let reported = false;
    const MAX_SILENT_FAILURES = 3;
    // HTTPS 页面不允许连接 ws://，必须用 wss://（部署在反向代理后面时同样是 https）。
    const scheme = location.protocol === "https:" ? "wss:" : "ws:";
    const connect = () => {
        socket = new WebSocket(`${scheme}//${location.host}${path}`);
        socket.onopen = () => {
            failures = 0;
            reported = false;
        };
        socket.onmessage = (event) => {
            const message = JSON.parse(event.data) as { type: string; data: unknown };
            onMessage(message.type, message.data);
        };
        socket.onclose = () => {
            if (closed) return;
            failures += 1;
            // 后台标签会被浏览器冻结/节流，长连接断开属于常态；页面在前台时也可能只是隧道抖动。
            // 只有连续多次连不回来、且用户正看着这个页面，才认为是服务端真的不可用。
            if (!reported && failures >= MAX_SILENT_FAILURES && document.visibilityState === "visible") {
                reported = true;
                onClose();
            }
            timer = setTimeout(connect, 3000);
        };
    };
    // 切回前台立刻重连，不用等退避时间；后台标签的定时器本身也被节流。
    const wake = () => {
        if (closed || document.visibilityState !== "visible") return;
        if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) return;
        clearTimeout(timer);
        connect();
    };
    document.addEventListener("visibilitychange", wake);
    connect();
    return () => {
        closed = true;
        clearTimeout(timer);
        document.removeEventListener("visibilitychange", wake);
        socket.close();
    };
}
