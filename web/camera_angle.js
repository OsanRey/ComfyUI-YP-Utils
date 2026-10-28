import { app } from "../../scripts/app.js";

const NODE_CLASS = "YP_CameraAngle";

function getWidget(node, name) {
    return node.widgets?.find((w) => w.name === name);
}

function hideWidget(widget) {
    if (!widget) return;
    widget.hidden = true;
    widget.options ??= {};
    widget.options.hidden = true;
    try { widget.syncLiveVisibilityOptions?.(); } catch (_) {}
}

function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
}

function fmtStrength(value) {
    return Number(value).toFixed(2).replace(/\.?0+$/, "");
}

const SHOT_HELP = {
    "auto": "План выбирается по расстоянию точки от центра: ближе — крупнее, дальше — шире.",
    "none": "Не добавлять указание крупности плана в промпт.",
    "extreme close-up": "Сверхкрупный план: небольшая деталь, например глаза или губы.",
    "close-up": "Крупный план: лицо или отдельная деталь занимает большую часть кадра.",
    "headshot": "Портрет головы и плеч.",
    "upper body": "Верхняя часть тела, примерно до пояса.",
    "medium shot": "Средний план: персонаж примерно до пояса, с частью окружения.",
    "cowboy shot": "Американский, или ковбойский, план: персонаж примерно от головы до середины бедра.",
    "full body": "Персонаж целиком, от головы до ног.",
    "wide shot": "Общий план: персонаж вместе с заметной частью окружения.",
    "extreme wide shot": "Дальний общий план: окружение занимает большую часть кадра, персонаж небольшой.",
};
const COMPOSITION_HELP = {
    "none": "Не добавлять специальный приём в промпт.",
    "rule of thirds": "Правило третей: главный объект расположен ближе к линиям или пересечениям третей кадра.",
    "centered composition": "Главный объект расположен в центре кадра.",
    "symmetrical composition": "Симметрия: левая и правая части кадра визуально уравновешены.",
    "negative space": "Персонаж занимает небольшую часть кадра; большую часть композиции оставляем свободной и без лишних деталей.",
    "diagonal composition": "Диагональные линии в композиции добавляют ощущение движения.",
    "dutch angle": "Голландский угол: весь кадр наклонён, горизонт идёт по диагонали. Эффект напряжения или неустойчивости.",
    "shallow depth of field": "Малая глубина резкости: главный объект резкий, фон размыт.",
    "deep focus": "Глубокий фокус: передний план и фон остаются резкими.",
    "silhouette": "Силуэт: тёмный контур персонажа на светлом фоне, детали в тени.",
    "backlighting": "Контровой свет: свет сзади подчёркивает контур персонажа.",
    "slight tilt": "Лёгкий наклон всего кадра, а не головы персонажа.",
    "strong tilt": "Выраженный диагональный наклон всего кадра.",
    "clockwise tilt": "Поворот кадра по часовой стрелке. Направление может соблюдаться неточно.",
    "counterclockwise tilt": "Поворот кадра против часовой стрелки. Направление может соблюдаться неточно.",
    "upside-down": "Весь кадр перевёрнут вверх ногами; модель может вместо этого изменить позу.",
};

function shotText(shot, style) {
    if (style === "prompt") return shot;
    return ({"extreme close-up": "extreme close-up, only a small facial detail fills the frame",
        "close-up": "close-up, face and shoulders fill the frame",
        "headshot": "headshot, framed around the head and shoulders",
        "upper body": "upper body, framed from the head to the waist",
        "medium shot": "medium shot, framed from the head to the waist",
        "cowboy shot": "cowboy shot, framed from the head to mid-thigh",
        "full body": "full body, visible from head to feet",
        "wide shot": "wide shot, the figure occupies a small area within the surrounding scene",
        "extreme wide shot": "extreme wide shot, the figure is distant and the surroundings dominate the frame"})[shot] ?? shot;
}

function uniqueClauses(parts) {
    const clauses = [], seen = new Set();
    for (const part of parts) {
        let depth = 0, token = "";
        const add = () => { const value = token.trim(); const key = value.toLowerCase();
            if (value && !seen.has(key)) { seen.add(key); clauses.push(value); } token = ""; };
        for (const char of part) {
            if (char === "," && depth === 0) { add(); continue; }
            if (char === "(" || char === "[") depth++;
            if (char === ")" || char === "]") depth = Math.max(0, depth - 1);
            token += char;
        }
        add();
    }
    return clauses;
}

function orbitParts(node) {
    const raw = Number(getWidget(node, "azimuth")?.value ?? 0);
    const angle = ((raw + 180) % 360 + 360) % 360 - 180;
    const sector = Math.floor((Math.abs(angle) + 22.5) / 45);
    const side = angle >= 0 ? "left" : "right";
    const views = ["front view", `three-quarter front view from the ${side}`,
        `profile view from the ${side}`, `three-quarter rear view from the ${side}`, "back view"];
    const descriptions = ["seen from the front", `seen from the ${side} at a three-quarter front angle`,
        `seen in profile from the ${side}`, `seen from the ${side} at a three-quarter rear angle`,
        "seen from behind"];
    const height = clamp(Number(getWidget(node, "elevation")?.value ?? 0), -90, 90);
    const vertical = height >= 75 ? "bird's-eye view" : height >= 35 ? "from above, high angle"
        : height >= 10 ? "high angle" : height > -10 ? "eye level" : height > -35 ? "low angle"
        : height > -75 ? "from below, low angle" : "worm's-eye view";
    const radius = clamp(Number(getWidget(node, "distance")?.value ?? 0.55), 0.15, 1);
    const autoShot = radius < 0.3 ? "close-up" : radius < 0.45 ? "upper body"
        : radius < 0.6 ? "medium shot" : radius < 0.8 ? "full body" : "wide shot";
    const shot = getWidget(node, "shot_type")?.value ?? "none";
    const base = getWidget(node, "text_style")?.value === "prompt"
        ? `${views[sector]}, ${vertical}`
        : `${descriptions[sector]}, ${vertical}`;
    return shot === "none" ? [base] : [base, shotText(shot === "auto" ? autoShot : shot, getWidget(node, "text_style")?.value ?? "natural")];
}

function tiltText(tilt, style) {
    const descriptions = {
        "none": ["", ""],
        "rule of thirds": ["subject positioned off-center near a vertical third of the frame", "off-center composition, rule of thirds"],
        "centered composition": ["subject centered in the composition", "centered composition"],
        "symmetrical composition": ["balanced symmetrical composition", "symmetrical composition"],
        "negative space": ["subject occupying a small part of the frame, large uncluttered empty space filling most of the composition",
            "negative space, small subject in frame, large empty background, minimalist composition"],
        "diagonal composition": ["composition arranged along diagonal lines", "diagonal composition"],
        "shallow depth of field": ["subject in sharp focus against a softly blurred background", "shallow depth of field, blurred background"],
        "deep focus": ["foreground and background both in sharp focus", "deep focus, deep depth of field"],
        "silhouette": ["subject shown as a dark silhouette against a bright background", "silhouette, bright background"],
        "backlighting": ["light from behind the subject outlining the silhouette", "backlighting, rim light"],
        "dutch angle": ["dutch angle", "dutch angle"],
        "slight tilt": ["slightly tilted composition", "slight dutch angle"],
        "strong tilt": ["strongly tilted diagonal composition", "strong dutch angle, diagonal composition"],
        "clockwise tilt": ["composition tilted clockwise", "clockwise frame tilt"],
        "counterclockwise tilt": ["composition tilted counterclockwise", "counterclockwise frame tilt"],
        "upside-down": ["entire composition rotated upside down", "upside-down composition, rotated frame"],
    };
    return (descriptions[tilt] ?? ["", ""])[style === "prompt" ? 1 : 0];
}

function buildText(node) {
    const enabled = getWidget(node, "enabled")?.value ?? "on";
    if (enabled === "off") return "";

    const style = getWidget(node, "text_style")?.value ?? "natural";
    const strength = Number(getWidget(node, "strength")?.value ?? 1);
    const tilt = getWidget(node, "tilt")?.value ?? "none";
    const custom = String(getWidget(node, "custom_text")?.value ?? "")
        .trim()
        .replace(/^,+|,+$/g, "")
        .trim();

    const parts = orbitParts(node);
    if (getWidget(node, "viewpoint")?.value === "off") parts.shift();

    const tiltDescription = tiltText(tilt, style);
    if (tiltDescription) parts.push(tiltDescription);
    if (custom) parts.push(custom);

    const out = uniqueClauses(parts);

    let text = out.join(", ");
    if (Math.abs(strength - 1.0) > 1e-6 && text) {
        text = `(${text}:${fmtStrength(strength)})`;
    }

    return text;
}

function setEnabledAppearance(node) {
    const enabled = getWidget(node, "enabled")?.value ?? "on";
    const pad = node.__ypCameraPad;
    if (!pad) return;

    const off = enabled === "off";
    pad.root.style.opacity = off ? "0.42" : "1";
    pad.pad.style.pointerEvents = off ? "none" : "auto";
    pad.text.value = off ? "(disabled)" : buildText(node);
}

function fitNode(node) {
    try {
        const size = node.computeSize?.();
        if (Array.isArray(size) && node.setSize && node.size) {
            node.setSize([
                Math.max(node.size[0], size[0] ?? node.size[0]),
                Math.max(node.size[1], size[1] ?? node.size[1]),
            ]);
        }
    } catch (_) {}

    node.setDirtyCanvas?.(true, true);
    node.graph?.setDirtyCanvas?.(true, true);
}

function createPadWidget(node) {
    if (node.__ypCameraPad) return node.__ypCameraPad;
    if (!node.addDOMWidget) return null;

    const root = document.createElement("div");
    root.style.display = "flex";
    root.style.flexDirection = "column";
    root.style.gap = "6px";
    root.style.width = "100%";
    root.style.boxSizing = "border-box";
    root.style.padding = "0 2px 2px";

    const label = document.createElement("div");
    label.textContent = "Ракурс взгляда · текст для промпта";
    label.style.fontSize = "12px";
    label.style.opacity = "0.7";
    label.style.userSelect = "none";

    const pad = document.createElement("div");
    pad.style.width = "220px";
    pad.style.maxWidth = "100%";
    pad.style.height = "220px";
    pad.style.minHeight = "220px";
    pad.style.alignSelf = "center";
    pad.style.touchAction = "none";
    pad.style.position = "relative";
    pad.style.boxSizing = "border-box";
    pad.style.borderRadius = "8px";
    pad.style.border = "1px solid rgba(255,255,255,0.10)";
    pad.style.background = "rgba(0,0,0,0.14)";
    pad.style.overflow = "hidden";
    pad.style.cursor = "crosshair";

    const hLine = document.createElement("div");
    hLine.style.position = "absolute";
    hLine.style.left = "0";
    hLine.style.right = "0";
    hLine.style.top = "50%";
    hLine.style.height = "1px";
    hLine.style.background = "rgba(255,255,255,0.13)";

    const vLine = document.createElement("div");
    vLine.style.position = "absolute";
    vLine.style.top = "0";
    vLine.style.bottom = "0";
    vLine.style.left = "50%";
    vLine.style.width = "1px";
    vLine.style.background = "rgba(255,255,255,0.13)";

    const dot = document.createElement("div");
    dot.style.position = "absolute";
    dot.style.width = "14px";
    dot.style.height = "14px";
    dot.style.borderRadius = "999px";
    dot.style.background = "rgba(255,255,255,0.95)";
    dot.style.border = "2px solid rgba(0,0,0,0.45)";
    dot.style.transform = "translate(-50%, -50%)";
    dot.style.boxShadow = "0 1px 4px rgba(0,0,0,0.35)";
    dot.style.pointerEvents = "none";

    const text = document.createElement("textarea");
    text.readOnly = true;
    text.wrap = "soft";
    text.spellcheck = false;
    text.style.width = "100%";
    text.style.height = "48px";
    text.style.minHeight = "48px";
    text.style.resize = "none";
    text.style.boxSizing = "border-box";
    text.style.border = "1px solid rgba(255,255,255,0.08)";
    text.style.borderRadius = "6px";
    text.style.padding = "7px 9px";
    text.style.background = "rgba(0,0,0,0.14)";
    text.style.color = "var(--fg-color, #ddd)";
    text.style.fontFamily = "monospace";
    text.style.fontSize = "11px";
    text.style.lineHeight = "1.3";
    text.style.outline = "none";

    const svgNS = "http://www.w3.org/2000/svg";
    const diagram = document.createElementNS(svgNS, "svg");
    diagram.setAttribute("viewBox", "0 0 220 220");
    diagram.setAttribute("preserveAspectRatio", "none");
    diagram.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none";
    diagram.innerHTML = `<circle cx="110" cy="110" r="88" fill="none" stroke="#555"/>
        <circle cx="110" cy="110" r="53" fill="none" stroke="#444" stroke-dasharray="3 4"/>
        <circle cx="110" cy="110" r="26" fill="none" stroke="#444" stroke-dasharray="3 4"/>
        <line class="sight" x1="110" y1="110" x2="110" y2="158" stroke="#73bcff" stroke-width="2"/>
        <circle cx="110" cy="110" r="10" fill="#507591" stroke="#99cfff"/>
        <path d="M 105 119 L 110 126 L 115 119" fill="#99cfff"/>
        <g fill="#bbb" font-size="11" text-anchor="middle">
        <text x="110" y="15">Сзади</text><text x="110" y="214">Спереди</text>
        <text x="26" y="106">Право</text><text x="194" y="106">Лево</text></g>`;
    const sight = diagram.querySelector(".sight");
    const directionLabels = Array.from(diagram.querySelectorAll("text"));
    const directionAngles = [180, 0, -90, 90];
    directionLabels.forEach((element, index) => {
        element.style.pointerEvents = "auto";
        element.style.cursor = "pointer";
        element.setAttribute("role", "button");
        element.setAttribute("tabindex", "0");
        element.setAttribute("aria-label", `Выбрать вид: ${element.textContent}`);
        const tip = document.createElementNS(svgNS, "title");
        tip.textContent = "Сторона относительно персонажа. Выбрать ракурс, сохранив расстояние и высоту";
        element.append(tip);
        const select = ev => {
            ev.stopPropagation();
            if (getWidget(node, "enabled")?.value === "off") return;
            setCameraWidgetValue(getWidget(node, "azimuth"), directionAngles[index]);
            update();
        };
        element.addEventListener("pointerdown", ev => ev.stopPropagation());
        element.addEventListener("click", select);
        element.addEventListener("keydown", ev => {
            if (ev.key === "Enter" || ev.key === " ") {
                ev.preventDefault();
                select(ev);
            }
        });
    });
    const status = document.createElement("div");
    status.style.cssText = "font-size:11px;color:var(--fg-color,#ddd);min-height:28px;line-height:14px";
    const hint = document.createElement("div");
    hint.style.cssText = "font-size:10px;opacity:.65;line-height:13px";
    hint.textContent = "Стороны относительно персонажа · Shift — шаг 45°. Расстояние задаёт план только при auto. Двойной щелчок — сброс. Текст задаёт пожелание модели, а не точный угол.";
    const controls = document.createElement("div");
    controls.style.cssText = "display:flex;flex-direction:column;gap:6px";
    const heightLabel = document.createElement("label");
    heightLabel.style.cssText = "display:flex;align-items:center;gap:8px;font-size:11px";
    const heightReset = document.createElement("button");
    heightReset.type = "button";
    heightReset.textContent = "Высота";
    heightReset.title = "Сбросить высоту на 0° — уровень глаз";
    heightReset.style.cssText = "appearance:none;background:none;border:0;padding:0;color:inherit;font:inherit;cursor:pointer";
    heightReset.addEventListener("click", ev => {
        ev.preventDefault();
        ev.stopPropagation();
        if (getWidget(node, "enabled")?.value === "off") return;
        setCameraWidgetValue(getWidget(node, "elevation"), 0);
        update();
    });
    heightLabel.append(heightReset);
    const heightSlider = document.createElement("input");
    heightSlider.type = "range";
    heightSlider.min = "-90";
    heightSlider.max = "90";
    heightSlider.step = "1";
    heightSlider.style.cssText = "flex:1;min-width:0;cursor:pointer";
    heightSlider.setAttribute("aria-label", "Высота точки наблюдения в градусах");
    heightSlider.title = "−90° снизу · 0° на уровне глаз · +90° сверху";
    heightSlider.addEventListener("input", () => {
        setCameraWidgetValue(getWidget(node, "elevation"), Number(heightSlider.value));
        update();
    });
    heightLabel.append(heightSlider);
    const selectionHelp = document.createElement("div");
    selectionHelp.style.cssText = "font-size:11px;opacity:.65;line-height:1.35;white-space:pre-line;overflow-wrap:anywhere";
    const viewpointLabel = document.createElement("label");
    viewpointLabel.style.cssText = "display:flex;align-items:center;gap:6px;font-size:11px;cursor:pointer";
    viewpointLabel.title = "Выключите, чтобы использовать только план и/или приём композиции. Положение точки сохранится.";
    const viewpointToggle = document.createElement("input");
    viewpointToggle.type = "checkbox";
    viewpointToggle.addEventListener("change", () => {
        setCameraWidgetValue(getWidget(node, "viewpoint"), viewpointToggle.checked ? "on" : "off");
        update();
    });
    viewpointLabel.append(viewpointToggle, "Добавлять ракурс взгляда");
    controls.append(heightLabel, viewpointLabel);
    const presets = document.createElement("select");
    presets.style.cssText = "font:12px sans-serif;color-scheme:dark;background:#292b30;color:#eee;border:1px solid #555;border-radius:4px;padding:4px;max-width:100%";
    presets.title = "Меняет ракурс, план и композицию. Ваш дополнительный текст и его вес сохраняются.";
    const presetValues = {
        "Портрет ¾": {azimuth: 45, elevation: 0, distance: .25, shot_type: "headshot", tilt: "none", viewpoint: "on"},
        "Полный рост, снизу": {azimuth: 0, elevation: -25, distance: .7, shot_type: "full body", tilt: "none", viewpoint: "on"},
        "Пространство вокруг": {shot_type: "wide shot", tilt: "negative space", viewpoint: "off"},
    };
    for (const name of ["Пресеты…", ...Object.keys(presetValues)]) {
        const option = document.createElement("option");
        option.value = name;
        option.textContent = name;
        option.style.cssText = "background:#292b30;color:#eee;font:12px sans-serif";
        presets.append(option);
    }
    presets.addEventListener("change", () => {
        if (getWidget(node, "enabled")?.value === "off") return;
        for (const [name, value] of Object.entries(presetValues[presets.value] ?? {})) setCameraWidgetValue(getWidget(node, name), value);
        presets.value = "Пресеты…";
        update();
        node.graph?.change?.();
    });
    controls.append(presets);
    pad.append(hLine, vLine, diagram, dot);
    root.append(label, pad, controls, status, text, selectionHelp, hint);

    const widget = node.addDOMWidget("camera_pad", "YP_CAMERA_PAD", root, {
        serialize: false,
        hideOnZoom: false,
        getMinHeight: () => 500,
        getHeight: () => 500,
    });

    if (widget) {
        widget.serialize = false;
        widget.options ??= {};
        widget.options.serialize = false;
    }

    const record = { widget, root, pad, dot, text };
    node.__ypCameraPad = record;

    const update = () => {
        viewpointToggle.checked = getWidget(node, "viewpoint")?.value !== "off";
        viewpointToggle.disabled = getWidget(node, "enabled")?.value === "off";
        presets.disabled = viewpointToggle.disabled;
        const shotValue = getWidget(node, "shot_type")?.value ?? "none";
        const methodValue = getWidget(node, "tilt")?.value ?? "none";
        const shotTip = SHOT_HELP[shotValue] ?? "Выбранный план.";
        const methodTip = COMPOSITION_HELP[methodValue] ?? "Выбранный приём.";
        const descriptions = [];
        if (shotValue !== "none") descriptions.push(`План: ${shotTip}`);
        if (methodValue !== "none") descriptions.push(`Приём: ${methodTip}`);
        if (methodValue === "negative space" && ["extreme close-up", "close-up", "headshot", "upper body"].includes(shotValue)) {
            descriptions.push("Крупный план может спорить с большим свободным пространством в кадре.");
        }
        selectionHelp.textContent = descriptions.join("\n");
        selectionHelp.style.display = descriptions.length ? "block" : "none";
        for (const [name, tip] of [["shot_type", shotTip], ["tilt", methodTip]]) {
            const w = getWidget(node, name);
            if (w) { w.options ??= {}; w.options.tooltip = tip; w.tooltip = tip; }
        }
        heightSlider.value = String(getWidget(node, "elevation")?.value ?? 0);
        heightSlider.disabled = getWidget(node, "enabled")?.value === "off";
        hLine.style.display = vLine.style.display = "none";
        hint.style.display = "block";
        for (const name of ["azimuth", "distance", "elevation"]) {
            const w = getWidget(node, name);
            if (w) {
                w.hidden = true;
                w.options ??= {};
                w.options.hidden = w.hidden;
                try { w.syncLiveVisibilityOptions?.(); } catch (_) {}
            }
        }
            const degrees = Number(getWidget(node, "azimuth")?.value ?? 0);
            directionLabels.forEach((element, index) => {
                const difference = Math.abs(((degrees - directionAngles[index] + 540) % 360) - 180);
                const selected = difference <= 22.5;
                element.setAttribute("fill", selected ? "#99cfff" : "#bbb");
                element.setAttribute("aria-pressed", String(selected));
            });
            const angle = degrees * Math.PI / 180;
            const radius = clamp(Number(getWidget(node, "distance")?.value ?? .55), .15, 1) * 40;
            const left = 50 + Math.sin(angle) * radius;
            const top = 50 + Math.cos(angle) * radius;
            sight.setAttribute("x2", String(left * 2.2));
            sight.setAttribute("y2", String(top * 2.2));
            const height = Number(getWidget(node, "elevation")?.value ?? 0);
            const shot = getWidget(node, "shot_type")?.value ?? "none";
            const planName = shot === "auto" ? orbitParts(node)[1]?.split(",")[0] : shot;
            const plan = shot === "none" ? "не задан" : `${planName} (${shot === "auto" ? "по расстоянию" : "вручную"})`;
            const viewActive = getWidget(node, "viewpoint")?.value !== "off";
            status.textContent = `${viewActive ? "Азимут" : "Ракурс выключен · сохранено"} ${Math.round(degrees)}° · Высота ${Math.round(height)}°\nПлан: ${plan}`;
            sight.style.opacity = viewActive ? "1" : ".3";
            dot.style.opacity = viewActive ? "1" : ".4";
            status.style.whiteSpace = "pre-line";
        dot.style.left = `${left}%`;
        dot.style.top = `${top}%`;

        setEnabledAppearance(node);
    };

    const applyPointer = (clientX, clientY, snap = false) => {
        if ((getWidget(node, "enabled")?.value ?? "on") === "off") return;

        const rect = pad.getBoundingClientRect();
        const nx = clamp((clientX - rect.left) / rect.width, 0, 1);
        const ny = clamp((clientY - rect.top) / rect.height, 0, 1);

        const dx = (nx - .5) / .4;
        const dy = (ny - .5) / .4;
        const radius = Math.hypot(dx, dy);
        if (radius > .02) {
            const degrees = Math.atan2(dx, dy) * 180 / Math.PI;
            setCameraWidgetValue(getWidget(node, "azimuth"), snap ? Math.round(degrees / 45) * 45 : Math.round(degrees));
        }
        setCameraWidgetValue(getWidget(node, "distance"), Number(clamp(radius, .15, 1).toFixed(2)));
        update();
    };

    // Keep all drag handling local to the reticle itself.
    // Do NOT attach pointermove to window: ComfyUI can swallow pointerup
    // while interacting with the graph, leaving a global drag "stuck".
    let activePointerId = null;

    const stopDrag = (ev = null) => {
        if (activePointerId === null) return;

        try {
            if (pad.hasPointerCapture?.(activePointerId)) {
                pad.releasePointerCapture(activePointerId);
            }
        } catch (_) {}

        activePointerId = null;
    };

    pad.addEventListener("pointerdown", (ev) => {
        if ((getWidget(node, "enabled")?.value ?? "on") === "off") return;
        if (ev.button !== 0) return;

        activePointerId = ev.pointerId;

        try {
            pad.setPointerCapture?.(ev.pointerId);
        } catch (_) {}

        applyPointer(ev.clientX, ev.clientY, ev.shiftKey);
        ev.preventDefault();
        ev.stopPropagation();
    });

    pad.addEventListener("pointermove", (ev) => {
        if (activePointerId !== ev.pointerId) return;

        // If the left mouse button is no longer physically held, stop
        // immediately even if ComfyUI/browser missed the pointerup event.
        if ((ev.buttons & 1) === 0) {
            stopDrag(ev);
            return;
        }

        const rect = pad.getBoundingClientRect();

        // Leaving the square commits the last in-bounds position and ends drag.
        if (
            ev.clientX < rect.left ||
            ev.clientX > rect.right ||
            ev.clientY < rect.top ||
            ev.clientY > rect.bottom
        ) {
            stopDrag(ev);
            return;
        }

        applyPointer(ev.clientX, ev.clientY, ev.shiftKey);
        ev.preventDefault();
        ev.stopPropagation();
    });

    pad.addEventListener("pointerup", stopDrag);
    pad.addEventListener("pointercancel", stopDrag);
    pad.addEventListener("lostpointercapture", () => {
        activePointerId = null;
    });

    pad.addEventListener("dblclick", () => {
        if ((getWidget(node, "enabled")?.value ?? "on") === "off") return;
        setCameraWidgetValue(getWidget(node, "azimuth"), 0);
        setCameraWidgetValue(getWidget(node, "distance"), .55);
        setCameraWidgetValue(getWidget(node, "elevation"), 0);
        update();
    });

    record.update = update;
    update();
    fitNode(node);

    return record;
}


function setCameraWidgetValue(widget, value) {
    if (!widget) return;

    try { widget.value = value; } catch (_) {}

    if (widget.inputEl) {
        try { widget.inputEl.value = String(value); } catch (_) {}
    }

    try { widget.callback?.(value); } catch (_) {}
}

function sanitizeCameraWidgets(node) {
    for (const [name, lo, hi, fallback] of [["azimuth", -180, 180, 0],
        ["elevation", -90, 90, 0], ["distance", .15, 1, .55]]) {
        const widget = getWidget(node, name);
        if (!widget) continue;
        const number = Number(widget.value);
        const safe = Number.isFinite(number) ? clamp(number, lo, hi) : fallback;
        if (widget.value !== safe) setCameraWidgetValue(widget, safe);
    }
    const enabled = getWidget(node, "enabled");
    if (enabled && !["on", "off"].includes(String(enabled.value))) {
        setCameraWidgetValue(enabled, "on");
    }

    const style = getWidget(node, "text_style");
    if (style && !["natural", "prompt"].includes(String(style.value))) {
        setCameraWidgetValue(style, "natural");
    }

    const strength = getWidget(node, "strength");
    if (strength) {
        const n = Number(strength.value);

        if (!Number.isFinite(n)) {
            // Older Camera Angle versions inserted text_style into the middle
            // of the widget list, so a saved "none" could land in strength.
            setCameraWidgetValue(strength, 1.0);
        } else {
            setCameraWidgetValue(
                strength,
                Math.max(0.8, Math.min(1.5, n))
            );
        }
    }

    const shot = getWidget(node, "shot_type");
    const validShots = new Set([
        "none",
        "auto",
        "close-up",
        "extreme close-up",
        "headshot",
        "upper body",
        "medium shot",
        "cowboy shot",
        "full body",
        "wide shot",
        "extreme wide shot",
    ]);
    if (shot && !validShots.has(String(shot.value))) {
        setCameraWidgetValue(shot, "none");
    }

    const tilt = getWidget(node, "tilt");
    if (tilt && !["none", "dutch angle", "slight tilt", "strong tilt", "clockwise tilt",
        "counterclockwise tilt", "upside-down", "rule of thirds", "centered composition",
        "symmetrical composition", "negative space", "diagonal composition",
        "shallow depth of field", "deep focus", "silhouette", "backlighting"].includes(String(tilt.value))) {
        setCameraWidgetValue(tilt, "none");
    }


}

function scheduleCameraSanitize(node) {
    sanitizeCameraWidgets(node);
    requestAnimationFrame(() => sanitizeCameraWidgets(node));

    for (const delay of [50, 150, 350]) {
        setTimeout(() => sanitizeCameraWidgets(node), delay);
    }
}

function migrateCameraValues(saved) {
    if (!Array.isArray(saved)) return null;
    const styled = ["natural", "prompt"].includes(saved[1]);
    const offset = styled ? 0 : -1;
    // Current layout has shot_type at index 3; historical XY layouts have a number.
    if (styled && typeof saved[3] !== "number") return null;
    if (!styled && typeof saved[1] !== "number") return null;
    const orbit = saved[8 + offset] === "orbit";
    return { enabled: saved[0], text_style: styled ? saved[1] : "natural",
        strength: saved[4 + offset], shot_type: saved[5 + offset],
        tilt: saved[6 + offset], custom_text: saved[7 + offset],
        azimuth: orbit ? saved[9 + offset] ?? 0 : clamp(Number(saved[2 + offset]) || 0, -1, 1) * 90,
        elevation: orbit ? saved[10 + offset] ?? 0 : clamp(Number(saved[3 + offset]) || 0, -1, 1) * 90,
        distance: orbit ? saved[11 + offset] ?? .55 : .55,
        viewpoint: orbit ? saved[12 + offset] ?? "on" : "on" };
}

function setup(node) {
    scheduleCameraSanitize(node);
    hideWidget(getWidget(node, "viewpoint"));
    const composition = getWidget(node, "tilt");
    if (composition) composition.label = "composition";
    for (const [name, tip] of Object.entries({
        text_style: "Для Anima 2.9B: natural — подробное описание кадра, prompt — короткие теги. Выход дополняет основной промпт с описанием персонажа и сцены.",
        strength: "Вес текста в формате (текст:вес). Его действие зависит от используемого текстового энкодера; это не сила ControlNet.",
        custom_text: "Дополнительный текст, который будет добавлен в конец описания.",
    })) {
        const w = getWidget(node, name);
        if (w) { w.options ??= {}; w.options.tooltip = tip; w.tooltip = tip; }
    }

    const pad = createPadWidget(node);
    if (!pad) return;

    const watched = [
        "enabled",
        "text_style",
        "strength",
        "shot_type",
        "tilt",
        "custom_text",
        "azimuth",
        "elevation",
        "distance",
        "viewpoint",
    ];

    for (const name of watched) {
        const w = getWidget(node, name);
        if (!w || w.__ypCameraHooked) continue;

        w.__ypCameraHooked = true;
        const originalCallback = w.callback;

        w.callback = function (...args) {
            const result = originalCallback?.apply(this, args);
            pad.update();
            return result;
        };
    }

    pad.update();
}

app.registerExtension({
    name: "YP.Utils.CameraAngle",

    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== NODE_CLASS) return;

        const originalCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            originalCreated?.apply(this, arguments);
            queueMicrotask(() => setup(this));
            setTimeout(() => setup(this), 50);
        };

        const originalConfigure = nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure = function () {
            originalConfigure?.apply(this, arguments);
            // onConfigure runs after LiteGraph assigned the old positional values.
            // Rewrite by name once; new saves contain only the current controls.
            const migrated = migrateCameraValues(arguments[0]?.widgets_values);
            if (migrated) {
                for (const [name, value] of Object.entries(migrated)) {
                    const w = getWidget(this, name);
                    if (w) w.value = value;
                }
            }
            queueMicrotask(() => setup(this));
        };
    },

    loadedGraphNode(node) {
        if (node?.comfyClass === NODE_CLASS || node?.type === NODE_CLASS) {
            queueMicrotask(() => setup(node));
        }
    },
});
