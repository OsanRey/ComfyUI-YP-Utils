// A filter and its individual chips share a single vocabulary.
// [filter title, English negative phrases with Russian tooltips]
const groups=[], presets=[];
function section(title,hint,rows) {
    const tags={};
    for(const [label,words] of rows) {
        Object.assign(tags,words);
        presets.push({title:label,family:title,section:"Фильтры",text:Object.keys(words).join(", ")+", "});
    }
    groups.push({title,hint,tags});
}

section("Качество и сжатие","Начните с одного заметного дефекта. Зерно и мягкость могут быть частью стиля.",[
    ["Низкое качество",{"worst quality":"Худшее качество","low quality":"Низкое качество","lowres":"Низкое разрешение"}],
    ["Сжатие",{"jpeg artifacts":"Артефакты JPEG","compression artifacts":"Следы сжатия","block artifacts":"Квадраты сжатия","pixelation":"Пикселизация"}],
    ["Шум и зерно",{"image noise":"Цифровой шум","color noise":"Цветной шум","film grain":"Плёночное зерно","hot pixels":"Яркие точки"}],
    ["Потеря деталей",{"low detail":"Недостаток деталей","muddy details":"Смазанные детали","smeared textures":"Размазанные фактуры","loss of detail":"Потеря мелких деталей"}],
    ["Цифровые артефакты",{"glitch":"Цифровой сбой","corrupted image":"Повреждённое изображение","scanlines":"Строки развёртки","moire pattern":"Муар"}]
]);
section("Резкость и оптика","Глубина резкости, движение и блики иногда нужны для кадра. Выбирайте их отдельно.",[
    ["Расфокус",{"blurry":"Размытость","out of focus":"Вне фокуса","soft focus":"Мягкий фокус"}],
    ["Смаз движения",{"motion blur":"Смаз движения","ghosting":"Призрачный след","double exposure":"Двойная экспозиция"}],
    ["Перешарп",{"oversharpened":"Избыточная резкость","edge halos":"Ореолы на границах","ringing artifacts":"Звон на контрастных краях"}],
    ["Дефекты объектива",{"chromatic aberration":"Цветные каёмки","lens distortion":"Оптическое искажение","barrel distortion":"Бочкообразная дисторсия","vignetting":"Виньетирование"}],
    ["Оптические эффекты",{"lens flare":"Блики объектива","excessive bloom":"Сильное свечение","light leaks":"Засветка плёнки","bokeh":"Кружки нерезкости"}]
]);
section("Свет и тон","Если нужен контрастный свет, оставьте глубокие тени и яркие блики.",[
    ["Пересвет",{"overexposed":"Пересвет","blown highlights":"Выбитые света","clipped whites":"Белые области без деталей"}],
    ["Провалы в тенях",{"underexposed":"Недодержка","crushed blacks":"Чёрные области без деталей","lost shadow detail":"Потеря деталей в тенях"}],
    ["Плоский свет",{"flat lighting":"Плоское освещение","low contrast":"Слабый контраст","washed out":"Блеклость"}],
    ["Ошибки теней",{"inconsistent lighting":"Несогласованное освещение","conflicting shadows":"Противоречивые тени","missing contact shadows":"Нет контактных теней","detached shadows":"Тени отделены от предметов"}]
]);
section("Цвет","Подбирайте фильтр по палитре. Не исключайте монохром, если нужен рисунок тушью.",[
    ["Избыточный цвет",{"oversaturated":"Перенасыщенность","neon colors":"Неоновые цвета","color clipping":"Обрезанные цветовые каналы"}],
    ["Тусклый цвет",{"desaturated":"Обесцвечивание","muted colors":"Приглушённые цвета","muddy colors":"Грязные цвета"}],
    ["Пятна и полосы",{"color banding":"Полосатые градиенты","posterization":"Ступенчатые тона","color bleeding":"Растекание цвета","color fringing":"Цветная окантовка"}],
    ["Монохром",{"monochrome":"Монохромное изображение","grayscale":"Оттенки серого","sepia":"Сепия"}]
]);
section("Надписи и оформление","Если в сцене нужны вывески или текст, исключайте только мешающие элементы.",[
    ["Подписи и знаки",{"watermark":"Водяной знак","signature":"Подпись","artist name":"Имя художника","logo":"Логотип","username":"Имя пользователя"}],
    ["Текст в кадре",{"text":"Текст","letters":"Буквы","numbers":"Цифры","caption":"Подпись к изображению","subtitles":"Субтитры"}],
    ["Ошибки типографики",{"garbled text":"Искажённый текст","misspelled words":"Ошибки в словах","illegible lettering":"Нечитаемые буквы","random characters":"Случайные символы"}],
    ["Рамки и поля",{"border":"Рамка","white border":"Белая рамка","black bars":"Чёрные полосы","letterboxing":"Поля над и под кадром"}],
    ["Интерфейс и скриншоты",{"user interface":"Интерфейс","screenshot":"Снимок экрана","hud":"Игровой интерфейс","cursor":"Курсор","timestamp":"Метка времени"}],
    ["Комиксная вёрстка",{"speech bubble":"Облачко речи","comic panels":"Панели комикса","multiple views":"Несколько ракурсов","split screen":"Разделённый экран","collage":"Коллаж"}]
]);
section("Композиция и объекты","Крупный план естественно обрезает часть фигуры. Фильтры кадрирования рассчитаны на общий план.",[
    ["Края кадра",{"cropped":"Обрезанный кадр","out of frame":"За границей кадра","cut off head":"Обрезана голова","cut off feet":"Обрезаны ступни"}],
    ["Дубли",{"duplicate":"Дубликат","cloned subjects":"Клоны персонажей","repeated objects":"Повторяющиеся предметы","duplicate face":"Повтор лица"}],
    ["Лишние персонажи",{"extra people":"Лишние люди","crowd":"Толпа","background characters":"Фоновые персонажи"}],
    ["Слияние объектов",{"merged objects":"Сросшиеся предметы","intersecting objects":"Пересечения предметов","floating objects":"Парящие объекты","broken geometry":"Нарушенная геометрия"}],
    ["Перспектива",{"bad perspective":"Ошибочная перспектива","tilted horizon":"Заваленный горизонт","warped perspective":"Искривлённая перспектива","inconsistent scale":"Несогласованный масштаб"}]
]);
section("Тело и поза","Для стилизованных персонажей выбирайте конкретные ошибки вместо общих ограничений пропорций.",[
    ["Анатомия",{"bad anatomy":"Ошибки анатомии","bad proportions":"Неверные пропорции","malformed body":"Деформация тела","distorted torso":"Искажённый торс"}],
    ["Лишние конечности",{"extra limbs":"Лишние конечности","extra arms":"Лишние руки","extra legs":"Лишние ноги","extra hands":"Лишние кисти"}],
    ["Пропавшие конечности",{"missing limbs":"Недостающие конечности","missing arms":"Отсутствуют руки","missing legs":"Отсутствуют ноги","missing hands":"Отсутствуют кисти"}],
    ["Суставы и поза",{"twisted limbs":"Перекрученные конечности","dislocated joints":"Смещённые суставы","impossible pose":"Невозможная поза","stiff pose":"Скованная поза"}],
    ["Шея и плечи",{"long neck":"Вытянутая шея","broken neck":"Излом шеи","uneven shoulders":"Неровные плечи","disconnected head":"Голова отделена от тела"}]
]);
section("Кисти и стопы","Для лап, перчаток и упрощённых персонажей ограничения пальцев могут мешать.",[
    ["Форма кисти",{"bad hands":"Ошибки кистей","poorly drawn hands":"Плохо нарисованные руки","deformed hands":"Деформированные кисти","reversed hands":"Перевёрнутые кисти"}],
    ["Число пальцев",{"extra fingers":"Лишние пальцы","missing fingers":"Недостающие пальцы","too many fingers":"Слишком много пальцев"}],
    ["Форма пальцев",{"fused fingers":"Сросшиеся пальцы","long fingers":"Вытянутые пальцы","twisted fingers":"Выкрученные пальцы","malformed fingers":"Деформированные пальцы"}],
    ["Хват",{"floating fingers":"Отделённые пальцы","broken wrists":"Излом запястий","unnatural grip":"Неестественный хват","fingers through objects":"Пальцы проходят сквозь предметы"}],
    ["Стопы",{"bad feet":"Ошибки стоп","extra toes":"Лишние пальцы ног","fused toes":"Сросшиеся пальцы ног","twisted ankles":"Выкрученные щиколотки","floating feet":"Стопы не касаются земли"}]
]);
section("Лицо и взгляд","Исключайте отдельные дефекты, сохраняя характерную асимметрию персонажа.",[
    ["Черты лица",{"poorly drawn face":"Плохо нарисованное лицо","distorted face":"Искажённое лицо","misplaced features":"Смещённые черты","extra face":"Лишнее лицо"}],
    ["Глаза",{"misaligned eyes":"Несовпадающие оси глаз","cross-eyed":"Сходящийся взгляд","extra eyes":"Лишние глаза","uneven eyes":"Неровные глаза"}],
    ["Зрачки и радужка",{"uneven pupils":"Разные зрачки","multiple pupils":"Несколько зрачков","deformed iris":"Искажённая радужка","missing pupils":"Нет зрачков"}],
    ["Рот и зубы",{"distorted mouth":"Искажённый рот","extra teeth":"Лишние зубы","fused teeth":"Сросшиеся зубы","double mouth":"Два рта"}],
    ["Кожа и ретушь",{"plastic skin":"Пластиковая кожа","waxy skin":"Восковая кожа","airbrushed skin":"Кожа после ретуши","overly smooth skin":"Чрезмерно гладкая кожа","uncanny valley":"Эффект зловещей долины"}],
    ["Волосы",{"helmet hair":"Волосы шлемом","floating hair strands":"Отдельно висящие пряди","hair clipping":"Пересечения волос","hair merging with clothes":"Волосы сливаются с одеждой"}]
]);
section("Furry и животные","Выбирайте признаки с учётом вида персонажа и задуманного числа хвостов или крыльев.",[
    ["Уши и морда",{"extra ears":"Лишние уши","duplicate ears":"Двойные уши","deformed muzzle":"Деформированная морда","misplaced snout":"Смещённая морда"}],
    ["Лапы",{"malformed paws":"Деформированные лапы","extra paws":"Лишние лапы","fused claws":"Сросшиеся когти","extra claws":"Лишние когти"}],
    ["Шерсть",{"plastic fur":"Пластиковая шерсть","clumped fur":"Слипшаяся шерсть","patchy fur":"Неравномерная шерсть","fur clipping":"Шерсть проходит сквозь предметы"}],
    ["Хвост",{"extra tails":"Лишние хвосты","detached tail":"Отделённый хвост","tail growing from wrong place":"Неверное место крепления хвоста"}],
    ["Крылья",{"extra wings":"Лишние крылья","detached wings":"Отделённые крылья","asymmetrical wings":"Асимметричные крылья","fused feathers":"Сросшиеся перья"}]
]);
section("Линии и рендеринг","Эти фильтры меняют характер изображения. Для рисунка оставьте нужные художественные приёмы.",[
    ["Неровный контур",{"jagged lines":"Ломаные линии","wobbly outlines":"Дрожащий контур","broken lineart":"Разрывы контура","double outlines":"Двойные контуры"}],
    ["Черновые линии",{"sketch":"Эскиз","rough lines":"Грубые линии","construction lines":"Линии построения","unfinished drawing":"Незаконченный рисунок"}],
    ["Условная графика",{"cartoon":"Мультяшность","anime":"Аниме","illustration":"Иллюстрация","cel shading":"Ступенчатые тени"}],
    ["Фотореализм",{"photorealistic":"Фотореалистичность","photograph":"Фотография","realistic skin texture":"Реалистичная фактура кожи"}],
    ["Объёмный рендер",{"3d render":"Трёхмерный рендер","cgi":"Компьютерная графика","low poly":"Низкая полигональность","plastic look":"Пластиковый вид"}]
]);
section("Материалы и окружение","Отделите проблемы фактуры от лишних элементов сцены.",[
    ["Одежда",{"clothing clipping":"Пересечения одежды","broken seams":"Обрывы швов","floating accessories":"Парящие аксессуары","mismatched sleeves":"Различающиеся рукава"}],
    ["Поверхности",{"stretched textures":"Растянутые текстуры","repeating texture":"Повтор фактуры","visible texture seams":"Видимые стыки текстур","melted details":"Оплывшие детали"}],
    ["Отражения",{"incorrect reflections":"Неверные отражения","missing reflection":"Отсутствует отражение","inconsistent reflections":"Несогласованные отражения"}],
    ["Перегруженный фон",{"cluttered background":"Захламлённый фон","busy background":"Пёстрый фон","distracting background":"Отвлекающий фон"}],
    ["Пустой фон",{"simple background":"Простой фон","white background":"Белый фон","blank background":"Пустой фон","transparent background":"Прозрачный фон"}],
    ["Архитектура",{"crooked walls":"Кривые стены","warped buildings":"Искажённые здания","misaligned windows":"Неровные окна","impossible stairs":"Невозможные лестницы"}]
]);

const bases=[
    ["Без негатива","Пустой текст для сравнения",""],
    ["Минимальный","Две общие метки","low quality, lowres"],
    ["Короткий","Качество и следы сжатия","worst quality, low quality, jpeg artifacts"],
    ["Без сжатия и шума","Блоки, пиксели и цифровой шум","compression artifacts, pixelation, image noise, color banding"],
    ["Чёткие детали","Смаз и потеря фактуры","blurry, out of focus, muddy details, smeared textures"],
    ["Чистые границы","Цветные каёмки и ореолы по контуру","chromatic aberration, edge halos, oversharpened, jagged lines"],
    ["Ровные градиенты","Полосы и ошибки цвета","color banding, posterization, color clipping, color noise"],
    ["Свет и тени","Потери в светах и тенях","blown highlights, crushed blacks, inconsistent lighting, conflicting shadows"],
    ["Технические дефекты","Цифровые сбои и сжатие","jpeg artifacts, glitch, scanlines, block artifacts, corrupted image"],
    ["Общая проработка","Небольшой набор для деталей и формы","lowres, blurry, low detail, compression artifacts, broken geometry"]
].map(([title,description,text])=>({title,description,text:text?text+", ":"",family:"Основы",section:"Основы"}));

function warnings(active) {
    const result=[];
    const has=(...keys)=>keys.some(k=>active.has(k));
    if(has("photorealistic","photograph")&&has("anime","illustration","cartoon"))
        result.push("Одновременно исключены фотография и рисованная стилистика.");
    if(has("cluttered background","busy background")&&has("simple background","blank background"))
        result.push("Исключены и простой, и насыщенный фон.");
    if(has("oversaturated")&&has("desaturated","muted colors"))
        result.push("Проверьте ограничения на насыщенные и приглушённые цвета.");
    if(has("text","letters","numbers")) result.push("Эти теги могут мешать надписям и вывескам.");
    if(has("cropped","cut off head","cut off feet")) result.push("Ограничения кадрирования могут мешать крупному плану.");
    return result;
}

export const negativeCatalog={
    groups,warnings,
    presets:[...bases,...presets].map((p,i)=>({...p,builtin:true,id:"negative."+p.title,
        name:i===0?p.title:"Негатив · "+p.title}))
};
