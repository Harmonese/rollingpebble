import { toastPubSub } from "../ui/Toast.js";

type Messages = { lrcSaved: string; lrcDownloadStarted: string; lrcSaveFailed: string };
type Native = { invoke: (command: string, args: Record<string, unknown>) => Promise<unknown> };
let saving = false;

export async function downloadText(text: string, filename: string, messages: Messages): Promise<void> {
    if (saving) return;
    saving = true;
    try {
        const native = (window as unknown as { __TAURI_INTERNALS__?: Native }).__TAURI_INTERNALS__;
        if (native) {
            const saved = await native.invoke("save_lrc_file", { text, filename });
            if (saved) toastPubSub.pub({ type: "success", text: messages.lrcSaved });
            return;
        }
        // Browser download location and confirmation are controlled by browser preferences.
        const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=UTF-8" }));
        const link = document.createElement("a");
        link.href = url;
        link.download = filename;
        document.body.appendChild(link);
        try {
            link.click();
        } finally {
            link.remove();
            window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
        }
        toastPubSub.pub({ type: "info", text: messages.lrcDownloadStarted });
    } catch {
        toastPubSub.pub({ type: "error", text: messages.lrcSaveFailed });
    } finally {
        saving = false;
    }
}
