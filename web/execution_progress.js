import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

const SETTING = "YP.Utils.SegmentedProgress";
const BACKGROUND_SETTING = "YP.Utils.BackgroundProgressTitle";
const clampProgress = (value) => Math.max(0, Math.min(1, Number(value) || 0));

// A background tab may pause animation frames while WebSocket events still arrive.
// Whichever runs first (frame or timer) consumes the same pending update once.
function createProgressScheduler(apply, env = globalThis) {
    let pending = false, frame = null, timer = null;
    const cancel = () => {
        if (frame != null) env.cancelAnimationFrame(frame);
        if (timer != null) env.clearTimeout(timer);
        frame = timer = null;
        pending = false;
    };
    const flush = () => {
        if (!pending) return;
        cancel();
        apply();
    };
    return {
        push() {
            if (pending) return;
            pending = true;
            timer = env.setTimeout(flush, 250);
            const id = env.requestAnimationFrame(flush);
            if (pending) frame = id;
            else if (id != null) env.cancelAnimationFrame(id);
        }, cancel,
    };
}

function executionOrder(output, definitions = {}, targets) {
    const roots = Array.isArray(targets) && targets.length ? targets.map(String)
        : Object.keys(output).filter((id) => definitions[output[id].class_type]?.output_node);
    const result = [], seen = new Set();
    function visit(id) {
        if (seen.has(id) || !output[id]) return;
        seen.add(id);
        for (const input of Object.values(output[id].inputs ?? {})) {
            if (Array.isArray(input) && input.length === 2 && output[String(input[0])]) visit(String(input[0]));
        }
        result.push(id);
    }
    for (const id of roots.length ? roots : Object.keys(output)) visit(id);
    return result;
}

class SegmentedExecution {
    constructor(spec = {}, timings = {}, now = () => performance.now()) {
        this.now = now;
        this.nodes = new Map();
        this.state = "running";
        this.active = null;
        this.addPlan(spec);
    }
    addPlan(spec, authoritative = false) {
        if (this.authoritative && !authoritative) return;
        const output = spec.output ?? {};
        const order = executionOrder(output, spec.definitions, spec.targets);
        if (authoritative) {
            this.authoritative = true;
            const live = new Set(order);
            for (const [id, node] of this.nodes) {
                if (!live.has(id) && (node.state === "pending" || node.state === "cached")) this.nodes.delete(id);
            }
        }
        for (const id of order) {
            const data = output[id];
            const node = this.ensure(id, data._meta?.title ?? data.class_type, data.class_type);
            node.weight = 1;
        }
    }
    ensure(id, title, type = "") {
        id = String(id);
        let node = this.nodes.get(id);
        if (!node) {
            node = { id, title: title || `Нода ${id}`, type, timingKey: `${type}:${id}`,
                weight: 1, progress: 0, state: "pending", started: null, learned: false };
            this.nodes.set(id, node);
        } else if (type) {
            node.title = title; node.type = type; node.timingKey = `${type}:${id}`;
        }
        return node;
    }
    start(id) {
        const node = this.ensure(id);
        if (node.state === "finished" || node.state === "cached") return node;
        node.state = "running";
        node.started ??= this.now();
        this.active = String(id);
        return node;
    }
    finish(id, cached = false) {
        const node = this.ensure(id);
        if (!cached && node.state === "cached") return;
        node.state = cached ? "cached" : "finished";
        node.progress = 1;
        if (this.active === String(id)) this.active = null;
    }
    update(id, value, maximum) {
        const node = this.start(id);
        if (node.state === "running" && Number(maximum) > 0)
            node.progress = Math.max(node.progress, clampProgress(Number(value) / Number(maximum)));
    }
    stop(state) {
        this.state = state;
        if (state === "success") {
            for (const node of this.nodes.values()) {
                if (node.state === "running") this.finish(node.id);
                else if (node.state === "pending") { node.state = "skipped"; node.weight = 1; node.progress = 1; }
            }
        }
        this.active = null;
    }
    groups(prefixes = [""] , titleFor = () => null) {
        const groups = new Map();
        for (const node of this.nodes.values()) {
            const prefix = prefixes.find((prefix) => !prefix || node.id.startsWith(prefix));
            const remainder = prefix === undefined ? null : node.id.slice(prefix.length);
            const key = remainder === null ? "__outside" : remainder.split(":")[0];
            let group = groups.get(key);
            if (!group) {
                group = { key, title: key === "__outside" ? "Остальной граф" : titleFor(key) || node.title,
                    weight: 0, complete: 0, running: false, cached: true, nodes: [] };
                groups.set(key, group);
            }
            group.weight += node.weight;
            group.complete += node.weight * node.progress;
            group.running ||= node.state === "running" && this.state === "running";
            group.cached &&= node.state === "cached";
            group.nodes.push(node);
        }
        return [...groups.values()];
    }
    get progress() {
        if (this.state === "success") return 1;
        const live = [...this.nodes.values()].filter((node) => node.state !== "skipped");
        const complete = live.reduce((sum, node) => sum + node.progress, 0);
        return live.length ? Math.min(.99, complete / live.length) : 0;
    }
}

function graphPrefixes(root, current) {
    if (!root || !current || root === current) return [""];
    const paths = [];
    function visit(graph, prefix, seen) {
        if (graph === current) { paths.push(prefix); return; }
        if (!graph || seen.has(graph)) return;
        const next = new Set(seen); next.add(graph);
        for (const node of graph.nodes ?? graph._nodes ?? [])
            if (node.subgraph) visit(node.subgraph, `${prefix}${node.id}:`, next);
    }
    visit(root, "", new Set());
    return paths.length ? paths : [""];
}

function currentExecutionNode(run) {
    const active = run?.nodes.get(run.active);
    return active?.state === "running" ? active
        : [...(run?.nodes.values() ?? [])].reverse().find((node) => node.state === "running");
}

function activeExecutionFill(run) {
    return run?.state === "success" ? 1 : clampProgress(currentExecutionNode(run)?.progress);
}

function activeExecutionLabel(run, root) {
    const active = currentExecutionNode(run);
    if (!run || run.state !== "running") return run?.state === "success" ? "Готово"
        : run?.state === "error" ? "Ошибка выполнения" : run?.state === "interrupted" ? "Выполнение остановлено" : "Готов к запуску";
    if (!active) return "Подготовка графа…";
    let graph = root, leaf = null;
    for (const id of active.id.split(":")) {
        leaf = graph?.getNodeById?.(id);
        graph = leaf?.subgraph;
    }
    const title = leaf?.title || active.type || active.title;
    return `${title}${active.progress > 0 ? ` · ${Math.floor(active.progress * 100)}%` : ""}`;
}

function progressBarBounds(rect, toolbar) {
    const available = Math.max(80, rect.width - 16);
    const width = Math.max(80, Math.min(520, toolbar?.width > 0 ? toolbar.width * .82 : 340, available));
    const right = Math.min(rect.right - 8, toolbar?.right ?? rect.right - 8);
    return { left: Math.max(rect.left + 8, right - width), width,
        top: toolbar && toolbar.bottom < rect.top + 150 ? Math.max(rect.top + 6, toolbar.bottom + 5) : rect.top + 6,
        height: toolbar?.height > 20 && toolbar.height < 100 ? Math.max(24, Math.min(32, Math.round(toolbar.height / 2))) : 24 };
}

app.registerExtension({
    name: "YP.Utils.SegmentedExecutionProgress",
    async setup() {
        let enabled = true, run = null, promptId = null, lastExecuting = null, contentSignature = "", detailedProgress = false;
        let definitions = {}, backgroundTitle = true, ownedTitle = null;
        let idleTitle = /^\s*\[\d+%\]/.test(document.title ?? "") ? "ComfyUI" : document.title || "ComfyUI";
        const renderScheduler = createProgressScheduler(render);
        const cachedIds = new Set();
        const plans = new Map(), submitting = [];
        const style = document.createElement("style");
        style.textContent = `
            .yp-execution-progress { position:fixed; z-index:1400; display:flex; gap:0; overflow:hidden;
                border:1px solid var(--border-color,#505055); border-radius:6px;
                background:var(--comfy-menu-bg,#262629); color:var(--fg-color,#ddd);
                font:11px sans-serif; box-sizing:border-box; pointer-events:auto; }
            .yp-execution-progress[hidden] { display:none; }
            .yp-execution-progress-track { position:relative; flex:1; min-width:0; overflow:hidden; }
            .yp-execution-progress-fill { position:absolute; inset:0 auto 0 0; background:#91afbb55;
                transition:width .18s linear; }
            .yp-execution-progress-label { position:relative; display:block; padding:0 9px;
                overflow:hidden; white-space:nowrap; text-overflow:ellipsis; line-height:var(--yp-progress-line,24px); }
            .yp-execution-progress-total { flex:0 0 56px; display:flex; align-items:center; justify-content:center;
                border-left:1px solid #ffffff28; font-weight:600; background:var(--comfy-input-bg,#303036); }
            .yp-execution-progress[data-state=error] .yp-execution-progress-total { color:#e2aaa5; }
        `;
        document.head.append(style);
        const bar = document.createElement("section");
        bar.className = "yp-execution-progress";
        bar.setAttribute("role", "progressbar");
        bar.setAttribute("aria-label", "Выполнение графа");
        bar.setAttribute("aria-valuemin", "0"); bar.setAttribute("aria-valuemax", "100");
        const track = document.createElement("div"); track.className = "yp-execution-progress-track";
        const fill = document.createElement("div"); fill.className = "yp-execution-progress-fill";
        const label = document.createElement("span"); label.className = "yp-execution-progress-label";
        track.append(fill, label);
        const total = document.createElement("span"); total.className = "yp-execution-progress-total";
        bar.append(track, total); document.body.append(bar);
        let observedPanel = null;
        const resizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
        app.ui.settings.addSetting({ id: SETTING, name: "YP Utils: панель прогресса",
            type: "boolean", defaultValue: true, onChange(value) { enabled = value; schedule(); } });
        enabled = app.ui.settings.getSettingValue(SETTING, true);
        app.ui.settings.addSetting({ id: BACKGROUND_SETTING, name: "YP Utils: процент в заголовке, включая фоновую вкладку",
            type: "boolean", defaultValue: true, onChange(value) { backgroundTitle = value; updateProgressTitle(); } });
        backgroundTitle = app.ui.settings.getSettingValue(BACKGROUND_SETTING, true);
        // Definitions identify output roots so disconnected nodes do not inflate the plan.
        api.getNodeDefs().then((value) => { definitions = value; }).catch(() => {});

        function updateProgressTitle() {
            if (backgroundTitle && run?.state === "running") {
                const active = currentExecutionNode(run);
                const overall = Math.floor(run.progress * 100);
                const nodePercent = Math.floor((active?.progress ?? 0) * 100);
                const name = activeExecutionLabel(run, app.rootGraph ?? app.graph).replace(/ · \d+%$/, "");
                // Match the HTML document.title getter before comparing or storing
                // the title. Otherwise our observer can endlessly retrigger itself.
                const title = `[${overall}%][${nodePercent}%] ${name} — ComfyUI`
                    .replace(/[\t\n\f\r ]+/g, " ");
                ownedTitle = title;
                if (document.title !== title) document.title = title;
            } else {
                if ((ownedTitle && document.title === ownedTitle)
                    || (backgroundTitle && run && run.state !== "running" && /^\s*\[\d+%\]/.test(document.title))) document.title = idleTitle;
                ownedTitle = null;
                if (document.title && !/^\s*\[\d+%\]/.test(document.title)) idleTitle = document.title;
            }
        }
        function schedule() {
            // The title must update immediately, independently of rendering or timer throttling.
            updateProgressTitle();
            renderScheduler.push();
        }
        function render() {
            const panel = document.querySelector(".graph-canvas-panel");
            const rect = panel?.getBoundingClientRect();
            if (panel !== observedPanel) {
                resizeObserver?.disconnect();
                if (panel) resizeObserver?.observe(panel);
                observedPanel = panel;
            }
            bar.hidden = !enabled || !rect || rect.width < 100 || rect.height < 80;
            if (bar.hidden) return;
            // Anchor below Run's floating control strip rather than the queue/sidebar.
            const runButton = [...document.querySelectorAll("button")].find((button) =>
                button.getAttribute("aria-label") === "Run" || button.id === "queue-button"
                || button.getAttribute("data-testid") === "queue-button");
            let toolbar = null, ancestor = runButton?.parentElement;
            // Find the enclosing control strip, including its padding, not just Run's button group.
            for (let depth = 0; ancestor && depth < 7; depth++, ancestor = ancestor.parentElement) {
                const box = ancestor.getBoundingClientRect();
                if (box.height >= 24 && box.height <= 100 && box.width > 80
                    && box.width <= Math.min(rect.width, 1100) && box.bottom < rect.top + 150) toolbar = box;
            }
            const bounds = progressBarBounds(rect, toolbar);
            Object.assign(bar.style, { left: `${bounds.left}px`, top: `${bounds.top}px`, width: `${bounds.width}px`, height: `${bounds.height}px` });
            bar.style.setProperty("--yp-progress-line", `${bounds.height - 2}px`);
            const root = app.rootGraph ?? app.graph;
            const percent = Math.floor((run?.progress ?? 0) * 100);
            const caption = activeExecutionLabel(run, root);
            const activePercent = activeExecutionFill(run) * 100;
            const signature = JSON.stringify([run?.state, percent, activePercent, caption]);
            if (signature === contentSignature) return;
            contentSignature = signature;
            bar.dataset.state = run?.state ?? "idle";
            bar.setAttribute("aria-valuenow", String(Math.floor(activePercent)));
            bar.setAttribute("aria-valuetext", `${caption}. Общий прогресс: ${percent}%`);
            fill.style.width = `${activePercent}%`;
            label.textContent = caption;
            bar.title = `${caption} · заливка: прогресс активной ноды · общий прогресс ${percent}%`;
            total.textContent = `${percent}%`;
            total.title = "Доля выполненных нод с учётом прогресса активной";
        }
        function spec(output, targets) { return { output, targets, definitions }; }
        const originalQueue = api.queuePrompt;
        api.queuePrompt = async function (...args) {
            const pending = spec(args[1]?.output ?? {}, args[2]?.partialExecutionTargets);
            submitting.push(pending);
            try {
                const result = await originalQueue.apply(this, args);
                if (result?.prompt_id) {
                    plans.set(String(result.prompt_id), pending);
                    while (plans.size > 30) plans.delete(plans.keys().next().value);
                    if (String(result.prompt_id) === promptId && run) run.addPlan(pending);
                }
                return result;
            } finally { submitting.splice(submitting.indexOf(pending), 1); }
        };
        function accepts(data) { return run && (!data?.prompt_id || String(data.prompt_id) === promptId); }
        function begin(data) {
            if (document.title && !/^\s*\[\d+%\]/.test(document.title)) idleTitle = document.title;
            promptId = String(data.prompt_id ?? ""); lastExecuting = null; detailedProgress = false;
            const plan = plans.get(promptId) ?? submitting[0];
            cachedIds.clear();
            run = new SegmentedExecution(plan);
            schedule();
            // The server rewrites Signal dependencies and prunes bypassed branches.
            // /queue contains that accepted prompt, unlike the submitted frontend snapshot.
            const id = promptId;
            if (typeof api.fetchApi === "function") api.fetchApi("/queue").then((response) => response.json()).then((queue) => {
                if (promptId !== id || run.state !== "running") return;
                const item = [...(queue.queue_running ?? []), ...(queue.queue_pending ?? [])].find((entry) => String(entry[1]) === id);
                if (item?.[2]) {
                    run.addPlan(spec(item[2], item[4]), true);
                    for (const cached of cachedIds) if (run.nodes.has(cached)) run.finish(cached, true);
                    schedule();
                }
            }).catch(() => {});
        }
        api.addEventListener("execution_start", ({ detail }) => begin(detail));
        api.addEventListener("execution_cached", ({ detail }) => {
            if (!accepts(detail)) return;
            for (const id of detail.nodes ?? []) {
                cachedIds.add(String(id));
                if (run.nodes.has(String(id))) run.finish(id, true);
            }
            schedule();
        });
        api.addEventListener("executing", ({ detail }) => {
            if (!accepts(detail)) return;
            const data = typeof detail === "object" && detail !== null ? detail : { node: detail };
            if (!detailedProgress && lastExecuting && String(data.node) !== lastExecuting) run.finish(lastExecuting);
            if (data.node != null) {
                const id = run.nodes.has(String(data.node)) ? String(data.node) : String(data.display_node ?? data.node);
                run.start(id); lastExecuting = id;
            } else lastExecuting = null;
            schedule();
        });
        api.addEventListener("progress", ({ detail }) => {
            if (!accepts(detail)) return;
            const id = String(detail.node ?? lastExecuting ?? "");
            if (id) run.update(id, detail.value, detail.max);
            schedule();
        });
        api.addEventListener("progress_state", ({ detail }) => {
            if (!run || (detail.prompt_id && String(detail.prompt_id) !== promptId)) begin(detail);
            if (!accepts(detail) || run.state !== "running") return;
            detailedProgress = true;
            for (const [runtimeId, data] of Object.entries(detail.nodes ?? {})) {
                const id = run.nodes.has(runtimeId) ? runtimeId : String(data.display_node_id ?? data.real_node_id ?? runtimeId);
                if (data.state === "finished") run.finish(id);
                else if (data.state === "running") run.update(id, data.value, data.max);
            }
            schedule();
        });
        for (const [event, state] of [["execution_success", "success"], ["execution_error", "error"], ["execution_interrupted", "interrupted"]])
            api.addEventListener(event, ({ detail }) => {
                if (!accepts(detail)) return;
                run.stop(state); plans.delete(promptId); schedule();
            });
        window.addEventListener("resize", schedule);
        document.addEventListener?.("visibilitychange", schedule);
        // Native title updates may be frame-delayed; keep our event-derived values authoritative
        // during this run without patching ComfyUI's bundled JavaScript.
        const titleElement = document.querySelector("title");
        if (titleElement && typeof MutationObserver !== "undefined")
            new MutationObserver(updateProgressTitle).observe(titleElement, { childList: true, characterData: true, subtree: true });
        if (typeof MutationObserver !== "undefined") new MutationObserver((mutations) => {
            if (mutations.some((mutation) => !bar.contains(mutation.target))) schedule();
        }).observe(document.body, { childList: true, subtree: true });
        // Also detects navigation into/out of nested Subgraphs and queue panel layout changes.
        setInterval(schedule, 250);
        schedule();
    },
});
