import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

const TYPE = "YP_CameraStage";
const names = ["width", "height", "pose", "azimuth", "elevation", "subject_rotation", "framing", "zoom", "subject_x", "subject_y", "roll", "fov", "floor"];
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

// One render in flight. Movement queues only the latest state without cancelling
// the frame being rendered, so continuous dragging cannot starve the preview.
function createPreviewPump(render) {
    let pending = false, running = false, stopped = false, timer = null;
    async function run() {
        timer = null;
        if (stopped || !pending) return;
        pending = false; running = true;
        try { await render(); }
        finally {
            running = false;
            if (pending && !stopped) timer = setTimeout(run, 0);
        }
    }
    return {
        request() {
            if (stopped) return;
            pending = true;
            if (!running && timer === null) timer = setTimeout(run, 0);
        },
        dispose() { stopped = true; pending = false; clearTimeout(timer); },
    };
}

function setup(node) {
    if (node._ypStage) { node._ypStage.refresh(); return; }
    const widget = name => node.widgets?.find(w => w.name === name);
    const root = document.createElement("div");
    root.style.cssText = "display:flex;flex-direction:column;gap:6px;padding:8px;box-sizing:border-box;color:#bbb;font:12px sans-serif;background:#222;border-radius:6px;height:100%;";
    const toolbar = document.createElement("div");
    toolbar.style.cssText = "display:flex;gap:5px;flex-wrap:wrap;flex:none";
    const canvas = document.createElement("canvas");
    canvas.width = 480; canvas.height = 340;
    canvas.style.cssText = "width:100%;height:340px;flex:none;touch-action:none;cursor:grab;background:#17191c;border-radius:4px;";
    const status = document.createElement("div");
    status.style.cssText = "min-height:15px;font-size:11px;color:#9ba5ae";
    const hint = document.createElement("div");
    hint.textContent = "Тянуть — ракурс · Shift + тянуть — положение · Колесо — масштаб. Depth подключается к Depth ControlNet.";
    hint.style.cssText = "font-size:11px;line-height:1.4;color:#999";
    root.append(toolbar, canvas, status, hint);
    let disposed = false, controller, frame = null, mode = "preview", bounds = null;
    let dragging = null;

    function draw() {
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#17191c"; ctx.fillRect(0, 0, canvas.width, canvas.height);
        if (!frame) return;
        const image = frame[mode];
        const scale = Math.min(canvas.width / image.width, canvas.height / image.height);
        const w = image.width * scale, h = image.height * scale;
        const x = (canvas.width - w) / 2, y = (canvas.height - h) / 2;
        bounds = { x, y, w, h };
        ctx.drawImage(image, x, y, w, h);
        if (mode === "preview") {
            ctx.strokeStyle = "#ffffff20"; ctx.lineWidth = 1;
            ctx.beginPath();
            for (const ratio of [1/3, 2/3]) {
                ctx.moveTo(x + w * ratio, y); ctx.lineTo(x + w * ratio, y + h);
                ctx.moveTo(x, y + h * ratio); ctx.lineTo(x + w, y + h * ratio);
            }
            ctx.stroke();
        }
    }
    function imageFrom(src) {
        return new Promise((resolve, reject) => {
            const image = new Image(); image.onload = () => resolve(image); image.onerror = reject; image.src = src;
        });
    }
    const pump = createPreviewPump(async () => {
            if (disposed) return;
            controller = new AbortController();
            status.textContent = "Обновление…";
            try {
                const values = Object.fromEntries(names.map(name => [name, widget(name)?.value]));
                const response = await api.fetchApi("/yp-utils/camera-stage/preview", {
                    method: "POST", headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(values), signal: controller.signal,
                });
                if (!response.ok) throw new Error(response.status === 404 ? "Перезапусти ComfyUI для запуска предпросмотра" : `Ошибка предпросмотра (${response.status})`);
                const result = await response.json();
                const [preview, depth] = await Promise.all([imageFrom(result.preview), imageFrom(result.depth)]);
                if (disposed) return;
                frame = { preview, depth }; draw();
                status.textContent = `${values.width} × ${values.height} · Ракурс ${Number(values.azimuth).toFixed(0)}° · Высота ${Number(values.elevation).toFixed(0)}°`;
            } catch (error) {
                if (!disposed && error.name !== "AbortError") status.textContent = error.message || "Не удалось загрузить предпросмотр";
            }
    });
    function refresh() { pump.request(); }
    function set(values) {
        for (const [name, value] of Object.entries(values)) {
            const w = widget(name); if (!w) continue;
            w.value = value;
        }
        node.graph?.change?.();
        app.graph?.setDirtyCanvas(true, true);
        refresh();
    }
    function button(label, title, action) {
        const b = document.createElement("button"); b.textContent = label; b.title = title;
        b.style.cssText = "background:#30343a;color:#ddd;border:1px solid #50545a;border-radius:4px;padding:4px 7px;cursor:pointer;font:11px sans-serif";
        b.onclick = action; toolbar.append(b); return b;
    }
    const toggle = button("Depth", "Переключить объёмный вид и карту глубины", () => {
        mode = mode === "preview" ? "depth" : "preview"; toggle.textContent = mode === "preview" ? "Depth" : "3D"; draw();
    });
    button("⅓ слева", "Персонаж на левой трети кадра", () => set({ subject_x: -1/3, subject_y: 0 }));
    button("⅓ справа", "Персонаж на правой трети кадра", () => set({ subject_x: 1/3, subject_y: 0 }));
    button("Пространство", "Небольшой персонаж слева, свободная область справа", () => set({ framing: "wide shot", zoom: 1, subject_x: -.45, subject_y: -.35 }));
    button("Сброс", "Вернуть фронтальный полный рост по центру", () => set({ azimuth: 0, elevation: 0, subject_rotation: 0, framing: "full body", zoom: 1, subject_x: 0, subject_y: 0, roll: 0, fov: 40 }));
    canvas.onpointerdown = event => {
        if (event.button !== 0 || !bounds) return;
        event.preventDefault(); event.stopPropagation();
        const rect = canvas.getBoundingClientRect();
        dragging = { id: event.pointerId, x: event.clientX, y: event.clientY,
            move: event.shiftKey, az: Number(widget("azimuth").value), el: Number(widget("elevation").value),
            sx: Number(widget("subject_x").value), sy: Number(widget("subject_y").value),
            w: bounds.w * rect.width / canvas.width, h: bounds.h * rect.height / canvas.height };
        canvas.setPointerCapture(event.pointerId); canvas.style.cursor = "grabbing";
    };
    canvas.onpointermove = event => {
        if (!dragging || event.pointerId !== dragging.id) return;
        event.preventDefault(); event.stopPropagation();
        const dx = event.clientX - dragging.x, dy = event.clientY - dragging.y;
        if (dragging.move) set({ subject_x: clamp(dragging.sx + dx * 2 / dragging.w, -1, 1), subject_y: clamp(dragging.sy - dy * 2 / dragging.h, -1, 1) });
        else set({ azimuth: ((dragging.az + dx * .65 + 180) % 360 + 360) % 360 - 180, elevation: clamp(dragging.el + dy * .45, -85, 85) });
    };
    function release(event) {
        if (!dragging || event.pointerId !== dragging.id) return;
        dragging = null; canvas.style.cursor = "grab";
        if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    }
    canvas.onpointerup = release; canvas.onpointercancel = release; canvas.onlostpointercapture = release;
    canvas.addEventListener("wheel", event => {
        event.preventDefault(); event.stopPropagation();
        set({ zoom: clamp(Number(widget("zoom").value) * Math.exp(-event.deltaY * .001), .25, 4) });
    }, { passive: false });
    const tooltips = {
        azimuth: "Положение наблюдения вокруг персонажа. 0° — спереди, 180° — сзади.",
        elevation: "Высота наблюдения: положительное значение — сверху.",
        subject_rotation: "Поворот самого манекена, независимо от точки наблюдения.",
        subject_x: "Положение в кадре: отрицательное — слева, положительное — справа.",
        subject_y: "Положение в кадре: отрицательное — снизу, положительное — сверху.",
        roll: "Наклон всего кадра (Dutch angle).", fov: "Угол обзора. Больше — сильнее перспектива.",
        floor: "Добавить плоскость пола в карту глубины.",
    };
    for (const name of names) {
        const w = widget(name); if (!w) continue;
        const original = w.callback;
        w.callback = function (...args) { const result = original?.apply(this, args); refresh(); return result; };
        if (tooltips[name]) { w.options ??= {}; w.options.tooltip = tooltips[name]; }
    }
    node.addDOMWidget("yp_camera_stage_preview", "div", root, { serialize: false, getMinHeight: () => 450, getMaxHeight: () => 450 });
    node._ypStage = { refresh, dispose() { disposed = true; pump.dispose(); controller?.abort(); root.remove(); } };
    node.setSize([Math.max(node.size[0], 440), Math.max(node.size[1], 800)]);
    refresh();
}

app.registerExtension({
    name: "YP.Utils.CameraStage",
    async beforeRegisterNodeDef(nodeType, data) {
        if (data.name !== TYPE) return;
        const created = nodeType.prototype.onNodeCreated, configured = nodeType.prototype.onConfigure, removed = nodeType.prototype.onRemoved;
        nodeType.prototype.onNodeCreated = function () { created?.apply(this, arguments); queueMicrotask(() => setup(this)); };
        nodeType.prototype.onConfigure = function () { configured?.apply(this, arguments); queueMicrotask(() => setup(this)); };
        nodeType.prototype.onRemoved = function () { this._ypStage?.dispose(); return removed?.apply(this, arguments); };
    },
});
