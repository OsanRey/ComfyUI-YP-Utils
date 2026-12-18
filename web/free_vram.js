import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

const label = "Очистить VRAM";
let pending = false;

async function freeVram() {
    if (pending) return;
    pending = true;
    let message;
    try {
        const response = await api.fetchApi("/free", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ unload_models: true, free_memory: true }),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        // ComfyUI acknowledges the flags before the worker performs cleanup.
        message = {
            severity: "info",
            summary: "Запрос на очистку VRAM принят",
            detail: "Если идёт генерация, ComfyUI дождётся её завершения.",
        };
    } catch (error) {
        message = {
            severity: "error",
            summary: "Не удалось запросить очистку VRAM",
            detail: error.message,
        };
    } finally {
        pending = false;
    }
    app.extensionManager.toast.add({ ...message, life: 4000 });
}

app.registerExtension({
    name: "YP.Utils.FreeVRAM",
    actionBarButtons: [{
        icon: "icon-[lucide--eraser] size-4",
        label,
        tooltip: "Выгрузить модели и очистить кэш ComfyUI без запуска воркфлоу",
        onClick: freeVram,
    }],
    beforeRegisterNodeDef(type, data) {
        if (data.name !== "ConditionalCleanVRAM") return;
        const created = type.prototype.onNodeCreated;
        type.prototype.onNodeCreated = function (...args) {
            const result = created?.apply(this, args);
            this.addWidget("button", label, false, freeVram, { serialize: false });
            return result;
        };
    },
});
