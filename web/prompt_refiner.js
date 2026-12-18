import { app } from "../../scripts/app.js";

const descriptions = {
    Universal: "Один абзац на английском. Сохраняет детали, уточняет свет и композицию.",
    Krea: "Оригинальная инструкция Krea-2. Запрещает надписи, если вы явно их не запросили.",
    "Natural Language": "Связное описание сцены, от персонажей и их взаимодействия до света и настроения.",
    "Danbooru Tags": "Английские теги через запятую, с подчёркиваниями внутри тегов.",
    Anime: "Аниме-иллюстрация с акцентом на мимику, позы, линии и тени.",
    Photorealistic: "Фотографическое описание с реалистичным светом, материалами и кадрированием.",
    "Light Polish": "Лёгкая правка с сохранением языка, тегов и весов.",
    "Translate Only": "Перевод на английский с сохранением имён, тегов и текста в кавычках.",
    Custom: "Ваша инструкция из поля instructions. Чтобы изменить её, закройте окно и отредактируйте поле.",
};

function showPresets(node, presets) {
    const widget = name => node.widgets.find(w => w.name === name)?.value;
    const dialog = document.createElement("dialog");
    dialog.style.cssText = "width:min(720px,90vw);padding:22px;border:1px solid #666;border-radius:14px;background:var(--comfy-menu-bg,#222);color:var(--input-text,#eee);font:15px/1.5 system-ui";
    dialog.innerHTML = `
        <form method="dialog" style="display:grid;gap:14px">
            <strong>Prompt Refiner · Системные инструкции</strong>
            <select aria-label="Просмотр пресета" style="padding:9px;font:inherit"></select>
            <div role="status"></div>
            <textarea readonly aria-label="Текст инструкции" spellcheck="false"
                style="box-sizing:border-box;width:100%;height:min(40vh,350px);resize:vertical;padding:14px;background:var(--comfy-input-bg,#141414);color:inherit;font:14px/1.55 monospace"></textarea>
            <div style="display:flex;justify-content:space-between;gap:10px">
                <button type="button" style="padding:8px 14px">Копировать</button>
                <button type="submit" style="padding:8px 14px">Закрыть</button>
            </div>
        </form>`;
    const select = dialog.querySelector("select");
    const text = dialog.querySelector("textarea");
    const copy = dialog.querySelector("button");
    const linked = name => node.inputs?.some(i => i.name === name && i.link != null);
    for (const name of [...Object.keys(presets), "Custom"]) {
        select.add(new Option(name, name));
    }
    if (!linked("preset") && [...select.options].some(o => o.value === widget("preset"))) {
        select.value = widget("preset");
    }
    function render() {
        const name = select.value;
        const external = name === "Custom" && linked("instructions");
        dialog.querySelector("[role=status]").textContent = descriptions[name] ?? name;
        text.value = name === "Custom" ? (external ? "" : widget("instructions") ?? "") : presets[name];
        text.placeholder = external ? "Инструкция поступает по подключению из другой ноды." : "Поле instructions пока пустое.";
        text.scrollTop = 0;
        copy.disabled = !text.value;
        copy.textContent = "Копировать";
    }
    select.onchange = render;
    copy.onclick = async () => {
        const value = text.value;
        try {
            await navigator.clipboard.writeText(value);
            if (text.value === value) copy.textContent = "Скопировано";
        } catch {
            text.select();
            copy.textContent = "Нажмите Ctrl+C";
        }
    };
    dialog.addEventListener("close", () => dialog.remove(), {once: true});
    render();
    document.body.append(dialog);
    dialog.showModal();
}

app.registerExtension({
    name: "YP.PromptRefiner.Presets",
    beforeRegisterNodeDef(type, data) {
        if (data.name !== "YP_PromptRefiner") return;
        const presets = data.input.required.preset[1]?.yp_presets;
        if (!presets) return;
        const previous = type.prototype.onNodeCreated;
        type.prototype.onNodeCreated = function (...args) {
            const result = previous?.apply(this, args);
            this.addWidget("button", "Посмотреть пресеты", false,
                () => showPresets(this, presets), {serialize: false});
            return result;
        };
    },
});
