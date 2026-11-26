import { config } from "./config.js";
import { interval, durationInterval, money, duration, localInput, moscowInputToISO, TIME_ZONE, filterItems, parseBackup, activeTimer, workBill, timerClock, invoiceFor, invoiceCandidates, invoiceTotal, invoiceCSV } from "./core.mjs";
import { localRepository, cloudRepository } from "./storage.mjs";
import { validateImages, MAX_TASK_IMAGES } from "./core.mjs";

const $ = id => document.getElementById(id);
const demo = new URLSearchParams(location.search).get("demo") === "1";
let data = { projects: [], items: [] }, project = "all", kind = "work";
let repository, client, owner, canEdit = false, ready = false, busy = false;
let authUser = null;
let editingItem = null, editorKind = "work", editingProject = null, revision = 0;
let editorTimer = false;
let editorDuration = false;
let editorImages = [];
const selectedTasks = new Set();
let confirmAction = null;
const dateFormat = new Intl.DateTimeFormat("ru-RU", { timeZone: TIME_ZONE, day: "numeric", month: "short" });
const clockFormat = new Intl.DateTimeFormat("ru-RU", { timeZone: TIME_ZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const make = (tag, className = "", content = "") => { const e = document.createElement(tag); e.className = className; e.textContent = content; return e; };
function action(label, text, handler, className = "icon-button") {
  const button = make("button", className, text);
  button.type = "button"; button.title = label; button.setAttribute("aria-label", label);
  button.addEventListener("click", handler); button.disabled = busy;
  return button;
}
function notice(message, error = false) {
  $("notice").textContent = message; $("notice").hidden = !message;
  $("notice").classList.toggle("notice--error", error);
  $("auth-notice").textContent = message; $("auth-notice").hidden = !message;
  $("auth-notice").classList.toggle("notice--error", error);
}
function photoGallery(images = [], editable = false) {
  const gallery = make("div", "task-photos");
  images.forEach((src, index) => {
    const card = make("div", "task-photo");
    const preview = action(`Открыть фото ${index + 1}`, "", () => {
      $("photo-full").src = src;
      $("photo-viewer").showModal();
    }, "task-photo__preview");
    const img = make("img"); img.src = src; img.alt = `Фото задачи ${index + 1}`; img.loading = "lazy";
    preview.append(img); card.append(preview);
    if (editable) card.append(action(`Удалить фото ${index + 1}`, "×", () => {
      editorImages.splice(index, 1); renderEditorPhotos();
    }, "task-photo__remove icon-button"));
    gallery.append(card);
  });
  return gallery;
}
function renderEditorPhotos() { $("item-photos").replaceChildren(photoGallery(editorImages, true)); }
async function encodePhoto(file) {
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) throw new Error("Используйте фото PNG, JPEG или WebP.");
  if (file.size > 20 * 1024 * 1024) throw new Error("Исходное фото не должно превышать 20 МБ.");
  const url = URL.createObjectURL(file);
  try {
    const image = document.createElement("img");
    await new Promise((resolve, reject) => { image.onload = resolve; image.onerror = () => reject(new Error("Не удалось прочитать фото.")); image.src = url; });
    const scale = Math.min(1, 1920 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale)); canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/webp", 0.88);
  } finally { URL.revokeObjectURL(url); }
}
async function addPhotos(files) {
  if (!files.length || busy || !canEdit || !$("editor").open) return;
  await perform(async () => {
    $("item-error").hidden = true;
    if (editorImages.length + files.length > MAX_TASK_IMAGES) throw new Error("К задаче можно прикрепить до 5 фото.");
    const added = [];
    for (const file of files) added.push(await encodePhoto(file));
    editorImages = validateImages([...editorImages, ...added]);
    renderEditorPhotos();
  }, "item-error");
}
function errorText(error) {
  if (["42P01", "42703", "PGRST204", "PGRST205", "PGRST202"].includes(error.code)) return "Хранилище нужно обновить. Выполните файл worktime/supabase.sql в SQL Editor вашего Supabase и нажмите «Обновить». Для знакомства с интерфейсом откройте ?demo=1.";
  if (error.code === "23503") return "В проекте остались задачи либо проект уже удалён. Обновите список.";
  if (error.code === "23505") return /worktime_one_timer/.test(error.message || "") ? "Уже есть незавершённый таймер. Обновите список и завершите текущую задачу." : "Запись уже существует. Обновите список.";
  if (/Timer changed/.test(error.message || "")) return "Таймер изменился на другом устройстве. Нажмите «Обновить», прежде чем продолжить.";
  if (error.code === "42501") {
    const reason = error.message ? ` Причина: ${error.message}` : "";
    if (canEdit || /permission denied/i.test(error.message || "")) return "База данных отклонила запрос из-за прав доступа. Проверьте права и политики Worktime: выполните supabase.sql в SQL Editor вашего Supabase и нажмите «Обновить»." + reason;
    return "Изменять данные может только владелец. Войдите своим аккаунтом." + reason;
  }
  if (/fetch|network|load failed/i.test(error.message || "")) return "Не удалось связаться с хранилищем. Проверьте интернет и нажмите «Обновить».";
  return error.message || "Не удалось выполнить действие.";
}
function setBusy(value) {
  busy = value;
  document.querySelectorAll("button").forEach(button => { button.disabled = value; });
  if (!value) {
    $("refresh").disabled = !client;
    $("export").disabled = !ready;
    $("login").disabled = !client;
    $("auth-login").disabled = !client;
    $("add-item").disabled = !ready || (kind === "work" && data.items.some(activeTimer));
    $("add-completed").disabled = !ready;
    $("new-invoice").disabled = !ready;
    if ($("invoice-dialog").open) updateInvoicePreview(false);
  }
}
async function perform(task, errorId) {
  if (busy) return;
  setBusy(true);
  try { await task(); }
  catch (error) {
    if (errorId) { $(errorId).textContent = errorText(error); $(errorId).hidden = false; }
    else notice(errorText(error), true);
  } finally { setBusy(false); }
}
function render() {
  const workspaceVisible = Boolean(authUser && ready);
  $("workspace").hidden = !workspaceVisible;
  $("skip").hidden = !workspaceVisible;
  $("auth-gate").hidden = workspaceVisible;
  $("auth-login").hidden = Boolean(authUser);
  const editable = ready && canEdit;
  for (const id of ["add-project", "manage-projects", "add-item", "import", "actions-heading", "new-invoice"]) $(id).hidden = !editable;
  $("add-item").hidden = !editable || !["work", "plan"].includes(kind);
  $("add-completed").hidden = !editable || kind !== "work";
  $("login").hidden = Boolean(authUser);
  $("logout").hidden = !authUser;
  $("access-label").textContent = demo ? "Локальное демо · без синхронизации" : canEdit ? "Вы вошли как владелец" : "Просмотр · изменения только владельцу";
  $("demo-banner").hidden = !demo;
  $("page-title").textContent = project === "all" ? "Обзор работы." : (data.projects.find(p => p.id === project)?.name || "Обзор работы.");
  const projects = [...data.projects].sort((a,b) => a.name.localeCompare(b.name, "ru"));
  const links = [{ id: "all", name: "Все проекты" }, ...projects].map((p, index) => {
    const button = action(p.name, "", () => { project = p.id; render(); }, "projects__button");
    button.classList.toggle("projects__button--active", p.id === project);
    button.setAttribute("aria-current", p.id === project ? "true" : "false");
    button.append(make("span", "projects__symbol", index === 0 ? "▦" : p.name.slice(0,1).toUpperCase()), make("span", "projects__name", p.name), make("span", "projects__count", String(data.items.filter(i => i.kind === "plan" && !i.done && (p.id === "all" || i.project_id === p.id)).length)));
    return button;
  });
  $("projects").replaceChildren(...links);
  const month = $("month").value;
  const currentItems = data.items.filter(i => !invoiceFor(data, i.id)?.paid_at);
  const work = filterItems(currentItems, { project, month });
  const plans = filterItems(data.items, { project, kind: "plan" });
  const sum = work.filter(i => !activeTimer(i)).reduce((acc,i) => { const bill = workBill(i); acc.amount += bill.amount; acc.minutes += bill.minutes; acc.free += bill.freeMinutes; return acc; }, { amount:0, minutes:0, free:0 });
  $("total").textContent = ready ? money(sum.amount) : "—";
  $("time-total").textContent = ready ? duration(sum.minutes) : "—";
  $("time-note").textContent = `${duration(sum.free)} не вошло в полные десятки`;
  $("plan-total").textContent = ready ? String(plans.filter(i => !i.done).length).padStart(2,"0") : "—";
  $("count-work").textContent = String(work.length);
  $("count-plan").textContent = String(plans.filter(i => !i.done).length);
  for (const tab of ["work", "plan", "invoices", "history"]) { $("tab-" + tab).classList.toggle("tabs__button--active", tab === kind); $("tab-" + tab).setAttribute("aria-pressed", String(tab === kind)); }
  $("journal-content").hidden = !["work", "plan"].includes(kind);
  $("invoice-list").hidden = ["work", "plan"].includes(kind);
  renderInvoices();
  $("period-label").hidden = kind === "plan"; $("plan-hint").hidden = kind === "work";
  $("add-item").textContent = kind === "work" ? "▶ Начать работу" : "＋ Добавить задачу";
  $("table-caption").textContent = kind === "work" ? "Журнал работы" : "Запланированные задачи";
  $("date-heading").textContent = kind === "work" ? "Когда · МСК" : "Создана · МСК";
  $("duration-heading").textContent = kind === "work" ? "Время" : "Статус";
  $("amount-heading").hidden = kind === "plan";
  $("billing-note").textContent = kind === "work" ? "Каждые полные 10 минут = 200 ₽" : "Запишите время, когда задача будет сделана";
  const visible = filterItems(currentItems, { project, month, kind, search: $("search").value });
  const rows = visible.map(item => {
    const row = make("tr");
    const task = make("td");
    task.append(make("div", `journal__title${item.done ? " journal__done" : ""}`, item.title));
    if (item.note) task.append(make("span", "journal__note", item.note));
    if (item.images?.length) task.append(photoGallery(item.images));
    const meta = make("div", "journal__meta"); meta.append(make("span", "journal__project", data.projects.find(p => p.id === item.project_id)?.name || "Проект")); task.append(meta); row.append(task);
    const invoice = invoiceFor(data, item.id);
    if (invoice) meta.append(make("span", "", "В счёте · ожидает оплаты"));
    const date = make("td", "journal__date");
    if (item.kind === "work") {
      const start = new Date(item.started_at), end = item.ended_at ? new Date(item.ended_at) : null;
      const ending = end ? `${localInput(start).slice(0,10) === localInput(end).slice(0,10) ? "" : dateFormat.format(end) + " "}${clockFormat.format(end)}` : item.timer_state === "paused" ? "пауза" : "в работе";
      date.append(make("span", "", dateFormat.format(start)), make("span", "journal__secondary", `${clockFormat.format(start)} — ${ending}`));
      date.title = `${start.toLocaleString("ru-RU", { timeZone: TIME_ZONE, hourCycle: "h23" })} — ${end ? end.toLocaleString("ru-RU", { timeZone: TIME_ZONE, hourCycle: "h23" }) : ending} МСК`;
      const bill = workBill(item);
      const time = make("td", "", duration(bill.minutes));
      if (bill.freeMinutes) time.append(make("span", "journal__secondary", `${bill.freeMinutes} мин без оплаты`));
      if (item.timer_state === "finished") time.append(make("span", "journal__secondary", "Без учёта пауз"));
      const amount = make("td", bill.amount ? "journal__amount" : "journal__free", bill.amount ? money(bill.amount) : activeTimer(item) ? money(0) : "Бесплатно");
      if (activeTimer(item)) amount.append(make("span", "journal__secondary", "Предварительно"));
      row.append(date, time, amount);
    } else { date.textContent = dateFormat.format(new Date(item.created_at)); row.append(date, make("td", "journal__status", item.done ? "✓ Выполнена" : "○ Предстоит")); }
    if (editable) {
      const cell = make("td"), group = make("div", "journal__actions");
      if (item.kind === "plan") {
        group.append(action(item.done ? "Вернуть в планы" : "Отметить выполненной", item.done ? "↶" : "✓", () => mutate(() => repository.saveItem({ ...item, done: !item.done }, true), "Статус задачи сохранён.")));
        group.append(action("Запустить таймер по задаче", "▶", () => openEditor(item, true)));
      }
      if (!invoice) group.append(action("Изменить задачу", "✎", () => openEditor(item)));
      if (!invoice && !activeTimer(item)) group.append(action("Удалить задачу", "×", () => confirmDelete(`Удалить «${item.title}»? Восстановить её можно будет только из копии.`, () => mutate(() => repository.removeItem(item.id), "Задача удалена."))));
      cell.append(group); row.append(cell);
    }
    return row;
  });
  $("rows").replaceChildren(...rows);
  $("empty").hidden = visible.length > 0;
  $("result-count").textContent = `${visible.length} ${kind === "work" ? "рабочих записей" : "задач"}`;
  const filtered = $("search").value.trim() || (kind === "work" && month);
  $("empty-title").textContent = !ready ? "Хранилище не подключено" : filtered ? "Здесь пока нет записей" : kind === "plan" ? "Освободите голову для работы" : "У вашей работы будет история";
  $("empty-description").textContent = !ready ? "Проверьте сообщение выше и нажмите «Обновить»." : filtered ? "Измените поиск или выберите другой период." : editable ? kind === "plan" ? "Запишите будущие задачи, чтобы всё важное было под рукой." : "Добавьте проект и запустите таймер первой задачи. Стоимость посчитается сама." : "Владелец ещё не добавил записи. Для изменений нужен вход.";
  $("add-first").hidden = !editable || Boolean(filtered) || Boolean(visible.length);
  $("add-first").textContent = data.projects.length ? kind === "plan" ? "＋ Добавить задачу" : "▶ Начать работу" : "＋ Создать первый проект";
  renderTimer();
  if (!busy) setBusy(false);
}
function invoiceTable(invoice) {
  const table = make("table", "journal__table invoice-table"), head = make("thead"), heading = make("tr"), body = make("tbody"), foot = make("tfoot"), total = make("tr");
  const caption = make("caption", "visually-hidden", "Задачи и стоимость счёта");
  for (const label of ["Задача / проект", "Дата · МСК", "Время", "Стоимость"]) heading.append(make("th", "", label));
  head.append(heading);
  for (const item of invoice.items) {
    const row = make("tr"), title = make("td");
    title.append(make("div", "journal__title", item.title), make("span", "journal__secondary", item.project_name));
    if (item.note) title.append(make("span", "journal__note", item.note));
    if (item.images?.length) title.append(photoGallery(item.images));
    row.append(title, make("td", "journal__date", localInput(item.started_at).slice(0,10)), make("td", "", duration(workBill(item).minutes)), make("td", "journal__amount", money(workBill(item).amount)));
    body.append(row);
  }
  total.append(make("th", "", "ИТОГО"), make("td"), make("td", "", duration(invoice.items.reduce((sum,i) => sum + workBill(i).minutes,0))), make("td", "journal__amount", money(invoiceTotal(invoice))));
  foot.append(total); table.append(caption, head, body, foot); return table;
}
function renderInvoices() {
  const invoices = (data.invoices ?? []).filter(i => (kind === "history" ? Boolean(i.paid_at) : !i.paid_at) && (project === "all" || i.items.some(task => task.project_id === project)))
    .sort((a,b) => (b.paid_at || b.created_at).localeCompare(a.paid_at || a.created_at));
  $("count-invoices").textContent = String((data.invoices ?? []).filter(i => !i.paid_at && (project === "all" || i.items.some(task => task.project_id === project))).length);
  if (kind === "history") {
    const cards = [];
    for (const p of data.projects) {
      if (project !== "all" && project !== p.id) continue;
      const card = make("article", "invoice-card");
      card.append(make("h2", "", p.name));
      for (const invoice of invoices) {
        const items = invoice.items.filter(task => task.project_id === p.id);
        if (!items.length) continue;
        const wrap = make("div", "journal__table-wrap");
        wrap.append(invoiceTable({ items }));
        card.append(make("p", "", `Оплачен ${localInput(invoice.paid_at).replace("T"," ")} МСК`), wrap,
          action("Скачать таблицу счёта", "Скачать весь счёт ↓", () => downloadInvoice(invoice), "button button--outline"));
      }
      if (card.children.length > 1) cards.push(card);
    }
    $("invoice-list").replaceChildren(...(cards.length ? cards : [make("p", "empty", "Оплаченные задачи появятся здесь после подтверждения оплаты счёта.")]));
    return;
  }
  const cards = invoices.map(invoice => {
    const card = make("article", "invoice-card"), top = make("div", "invoice-card__top"), info = make("div"), controls = make("div", "invoice-card__actions");
    info.append(make("h2", "", `Счёт · ${invoice.period_start} — ${invoice.period_end}`), make("p", "", invoice.paid_at ? `Оплачен ${localInput(invoice.paid_at).replace("T", " ")} МСК` : "Ожидает оплаты"));
    top.append(info, make("strong", "invoice-card__total", money(invoiceTotal(invoice))));
    controls.append(action("Скачать таблицу счёта", "Скачать таблицу ↓", () => downloadInvoice(invoice), "button button--outline"));
    if (canEdit && !invoice.paid_at) {
      controls.append(action("Отметить счёт оплаченным", "✓ Оплачен", () => {
        confirmDelete(`Подтвердить оплату ${money(invoiceTotal(invoice))} за ${invoice.period_start} — ${invoice.period_end}? Задачи появятся в разделе «Оплаченные задачи».`, async () => {
          await mutate(() => repository.payInvoice(invoice.id), "Оплата сохранена. Задачи доступны в разделе «Оплаченные задачи».");
        }, "Подтвердить оплату?", "Да, оплачен" );
      }, "button button--primary"));
      controls.append(action("Удалить счёт", "Удалить", () => {
        confirmDelete(`Удалить счёт за ${invoice.period_start} — ${invoice.period_end} на ${money(invoiceTotal(invoice))}? Задачи останутся в журнале, их можно будет включить в новый счёт.`,
          () => mutate(() => repository.removeInvoice(invoice.id), "Счёт удалён. Задачи доступны для нового счёта."), "Удалить счёт?");
      }, "button button--danger"));
    }
    const details = make("details"), summary = make("summary", "", `Задачи: ${invoice.items.length} · посмотреть состав`), wrap = make("div", "journal__table-wrap");
    wrap.append(invoiceTable(invoice)); details.append(summary, wrap); card.append(top, controls, details); return card;
  });
  if (!cards.length) {
    const empty = make("div", "empty");
    empty.append(make("h2", "", "Пока нет счетов к оплате"), make("p", "", "Нажмите «Составить счёт» и отметьте проекты или отдельные задачи.")); cards.push(empty);
  }
  $("invoice-list").replaceChildren(...cards);
}
function downloadInvoice(invoice) {
  const url = URL.createObjectURL(new Blob([invoiceCSV(invoice)], { type:"text/csv;charset=utf-8" })), link = document.createElement("a");
  link.href = url; link.download = `worktime-${invoice.period_start}-${invoice.period_end}-${invoice.id.slice(0,8)}.csv`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function updateInvoicePreview(clearError = true) {
  const items = invoiceCandidates(data).filter(item => selectedTasks.has(item.id));
  $("invoice-preview").textContent = `ИТОГО · Задач: ${items.length} · ${money(invoiceTotal({ items }))}`;
  $("invoice-submit").disabled = busy || !items.length;
  if (clearError) $("invoice-error").hidden = true;
}
function invoiceChoice(text, className) {
  const label = make("label", className), checkbox = make("input");
  checkbox.type = "checkbox";
  label.append(checkbox, make("span", "", text));
  return { label, checkbox };
}
function showInvoiceChoices() {
  selectedTasks.clear();
  const candidates = invoiceCandidates(data);
  const groups = [];
  for (const p of data.projects) {
    const tasks = candidates.filter(task => task.project_id === p.id);
    if (!tasks.length) continue;
    const group = make("fieldset", "invoice-choices"), legend = make("legend");
    const all = invoiceChoice(p.name, "invoice-choice");
    legend.append(all.label); group.append(legend);
    const boxes = tasks.map(task => {
      const bill = workBill(task);
      const choice = invoiceChoice(`${task.title} · ${localInput(task.started_at).slice(0,10)} · ${duration(bill.minutes)} · ${money(bill.amount)}`, "invoice-choice");
      choice.checkbox.value = task.id;
      group.append(choice.label);
      return choice.checkbox;
    });
    function sync() {
      const count = boxes.filter(box => box.checked).length;
      all.checkbox.checked = count === boxes.length;
      all.checkbox.indeterminate = count > 0 && count < boxes.length;
      for (const box of boxes) {
        if (box.checked) selectedTasks.add(box.value);
        else selectedTasks.delete(box.value);
      }
      updateInvoicePreview();
    }
    all.checkbox.addEventListener("change", () => {
      for (const box of boxes) box.checked = all.checkbox.checked;
      sync();
    });
    for (const box of boxes) box.addEventListener("change", sync);
    groups.push(group);
  }
  $("invoice-choices").replaceChildren(...(groups.length ? groups : [make("p", "form__description", "Нет завершённых задач для нового счёта.")]));
  updateInvoicePreview();
}
$("new-invoice").addEventListener("click", () => {
  if (!canEdit || !ready || busy) return;
  showInvoiceChoices(); $("invoice-dialog").showModal();
});
$("invoice-form").addEventListener("submit", event => {
  event.preventDefault();
  perform(async () => {
    requireEdit();
    const id = crypto.randomUUID();
    const taskIds = [...selectedTasks];
    await repository.createInvoice({ id, taskIds });
    if (!data.items.some(task => selectedTasks.has(task.id) && task.project_id === project)) project = "all";
    $("invoice-dialog").close(); kind = "invoices";
    try { await refresh(); notice("Счёт создан. Скачайте таблицу и отправьте её заказчику. После оплаты нажмите «Оплачен»."); }
    catch (error) { notice(`Счёт сохранён. Не удалось обновить список: ${errorText(error)}`, true); }
  }, "invoice-error");
});
function renderTimer() {
  const task = data.items.find(activeTimer);
  $("timer").hidden = !task;
  $("timer-controls").hidden = !canEdit;
  if (!task) return;
  $("timer").classList.toggle("timer--paused", task.timer_state === "paused");
  $("timer-status").textContent = task.timer_state === "paused" ? "НА ПАУЗЕ · ВРЕМЯ НЕ ИДЁТ" : "В РАБОТЕ";
  $("timer-title").textContent = task.title;
  $("timer-project").textContent = `${data.projects.find(p => p.id === task.project_id)?.name || "Проект"} · начало ${new Date(task.started_at).toLocaleString("ru-RU", {timeZone:TIME_ZONE,day:"numeric",month:"short",hour:"2-digit",minute:"2-digit",hourCycle:"h23"})} МСК`;
  $("timer-toggle").textContent = task.timer_state === "paused" ? "▶ Продолжить" : "Ⅱ Пауза";
  tickTimer();
}
function tickTimer() {
  const task = data.items.find(activeTimer);
  if (!task) return;
  $("timer-clock").textContent = timerClock(task);
  $("timer-cost").textContent = `${money(workBill(task).amount)} · предварительно`;
}
async function controlTimer(operation) {
  const task = data.items.find(activeTimer);
  if (!task) return;
  await mutate(() => repository.timerAction(task.id, operation, task.timer_version), operation === "finish" ? "Задача завершена. В журнале сохранено время без перерывов." : operation === "pause" ? "Таймер на паузе. Перерыв не оплачивается." : "Таймер продолжен.");
}
async function refresh() {
  if (!authUser) { render(); return; }
  const request = ++revision;
  if (!repository) {
    const { data: settings, error } = await client.from("worktime_settings").select("owner_id").single();
    if (request !== revision) return;
    if (error) throw error;
    owner = settings.owner_id;
    canEdit = authUser === owner;
    repository = demo ? localRepository(localStorage) : cloudRepository(client, owner);
  }
  const next = await repository.list();
  if (request !== revision) return;
  data = next; ready = true;
  if (project !== "all" && !data.projects.some(p => p.id === project)) project = "all";
  render();
}
function requireEdit() { if (!canEdit || !ready) throw new Error("Войдите владельцем и дождитесь загрузки данных."); }
async function mutate(operation, message) {
  return perform(async () => {
    requireEdit(); await operation();
    try { await refresh(); notice(message); }
    catch (error) { notice(`Изменение сохранено, но обновить список не удалось. ${errorText(error)}`, true); }
  });
}
function openEditor(item = null, startTimer = false, completed = false) {
  if (!canEdit || !ready || busy) return;
  const timer = startTimer || (!item && kind === "work" && !completed);
  const timedItem = Boolean(item?.timer_state && item.timer_state !== "manual" && !timer);
  if (timer && data.items.some(activeTimer)) { notice("Сначала завершите текущий таймер. Одновременно можно вести одну задачу.", true); return; }
  if (!data.projects.length) return openProject();
  editingItem = item;
  editorTimer = timer;
  editorDuration = completed;
  editorKind = timer || completed ? "work" : item?.kind || kind;
  $("item-form").reset(); $("item-error").hidden = true;
  $("editor-title").textContent = editorKind === "plan" ? item ? "Изменить задачу" : "Новая задача" : "Изменить запись";
  if (timer) $("editor-title").textContent = "Запустить таймер";
  if (completed) $("editor-title").textContent = "Добавить выполненную задачу";
  $("item-project").replaceChildren(...data.projects.map(p => { const option = make("option", "", p.name); option.value = p.id; return option; }));
  $("item-project").value = item?.project_id || (project !== "all" ? project : data.projects[0].id);
  $("item-title").value = item?.title || ""; $("item-note").value = item?.note || "";
  editorImages = [...(item?.images || [])]; renderEditorPhotos();
  $("time-fields").hidden = editorKind !== "work"; $("calculation").hidden = timer || editorKind !== "work";
  $("end-label").hidden = timer || timedItem || completed;
  $("duration-fields").hidden = !completed;
  for (const id of ["spent-hours", "spent-minutes"]) { $(id).disabled = !completed; $(id).required = completed; }
  $("spent-hours").value = "0"; $("spent-minutes").value = "30";
  $("timer-editor-note").hidden = !timer && !timedItem;
  $("timer-editor-note").textContent = timer ? "Укажите, когда начали работу, и нажмите «Пуск». Перерывы исключаются кнопкой «Пауза»." : "Активное время рассчитано таймером без пауз. Здесь можно изменить название, проект и примечание.";
  $("item-submit").textContent = timer ? "▶ Пуск" : "Сохранить";
  for (const id of ["start", "start-date"]) $(id).required = editorKind === "work" && !timedItem;
  for (const id of ["end", "end-date"]) $(id).required = editorKind === "work" && !timer && !timedItem && !completed;
  for (const id of ["start", "start-date", "end", "end-date"]) $(id).disabled = timedItem;
  if (completed) for (const id of ["end", "end-date"]) $(id).disabled = true;
  setEditorTime("start", item?.started_at || (timer ? Date.now() : Date.now() - 30 * 60000));
  setEditorTime("end", item?.ended_at || new Date());
  updateCalculation(); $("editor").showModal(); $("item-title").focus();
}
function setEditorTime(id, value) {
  const [date, time] = localInput(value).split("T");
  $(id + "-date").value = date; $(id).value = time;
}
function editorTime(id) { return moscowInputToISO(`${$(id + "-date").value}T${$(id).value}`); }
function completedInterval() { return durationInterval(editorTime("start"), $("spent-hours").value, $("spent-minutes").value); }
function updateCalculation() {
  try {
    const timedItem = editingItem?.timer_state && editingItem.timer_state !== "manual" && !editorTimer;
    const completed = editorDuration ? completedInterval() : null;
    const bill = timedItem ? workBill(editingItem) : interval(completed?.started_at || editorTime("start"), completed?.ended_at || editorTime("end"));
    $("calc-time").textContent = duration(bill.minutes); $("calc-amount").textContent = money(bill.amount);
    $("calc-note").textContent = `${bill.blocks} × 200 ₽${bill.freeMinutes ? ` · ${bill.freeMinutes} мин без оплаты` : ""}. ${timedItem ? "Общее активное время без пауз." : "Каждый интервал рассчитывается отдельно."}`;
  } catch (error) { $("calc-time").textContent = editorDuration ? "Проверьте потраченное время" : "Проверьте начало и окончание"; $("calc-amount").textContent = "—"; $("calc-note").textContent = editorDuration ? error.message : "Окончание должно быть позже начала. После полуночи выберите следующий день."; }
}
function projectList() {
  $("project-list").replaceChildren(...data.projects.map(p => {
    const row = make("div", "project-list__row"); row.append(make("span", "", p.name), action(`Переименовать ${p.name}`, "Изменить", () => { editingProject = p; $("project-title").textContent = "Изменить проект"; $("project-name").value = p.name; $("project-name").focus(); }, "text-button"), action(`Удалить ${p.name}`, "×", () => {
      if (data.items.some(i => i.project_id === p.id)) { $("project-error").textContent = "Сначала удалите или перенесите все задачи проекта."; $("project-error").hidden = false; return; }
      confirmDelete(`Удалить пустой проект «${p.name}»?`, async () => { await mutate(() => repository.removeProject(p.id), "Проект удалён."); projectList(); });
    })); return row;
  }));
}
function openProject() {
  if (!canEdit || !ready || busy) return;
  editingProject = null; $("project-form").reset(); $("project-error").hidden = true; $("project-title").textContent = "Новый проект";
  projectList(); $("project-dialog").showModal(); $("project-name").focus();
}
function confirmDelete(message, handler, title = "Удалить запись?", label = "Удалить") {
  confirmAction = handler; $("confirm-title").textContent = title; $("confirm-text").textContent = message;
  const button = $("confirm-dialog").querySelector('[value="delete"]');
  button.textContent = label; button.className = label === "Удалить" ? "button button--danger" : "button button--primary";
  $("confirm-dialog").returnValue = "cancel"; $("confirm-dialog").showModal();
}
$("confirm-dialog").addEventListener("close", () => { const handler = confirmAction; confirmAction = null; if ($("confirm-dialog").returnValue === "delete") handler?.(); });
document.querySelectorAll("[data-close]").forEach(button => button.addEventListener("click", () => { if (!busy) $(button.dataset.close).close(); }));
document.querySelectorAll("dialog").forEach(dialog => dialog.addEventListener("cancel", event => { if (busy) event.preventDefault(); }));
$("add-project").addEventListener("click", openProject); $("manage-projects").addEventListener("click", openProject);
$("add-item").addEventListener("click", () => openEditor()); $("add-first").addEventListener("click", () => openEditor());
$("add-completed").addEventListener("click", () => openEditor(null, false, true));
$("timer-toggle").addEventListener("click", () => controlTimer(data.items.find(activeTimer)?.timer_state === "paused" ? "resume" : "pause"));
$("timer-finish").addEventListener("click", () => controlTimer("finish"));
$("timer-edit").addEventListener("click", () => { const task = data.items.find(activeTimer); if (task) openEditor(task); });
for (const id of ["start", "start-date", "end", "end-date", "spent-hours", "spent-minutes"]) $(id).addEventListener("input", updateCalculation);
$("search").addEventListener("input", render); $("month").addEventListener("change", render);
$("all-time").addEventListener("click", () => { $("month").value = ""; render(); });
for (const tab of ["work", "plan", "invoices", "history"]) $("tab-" + tab).addEventListener("click", () => { kind = tab; render(); });
$("refresh").addEventListener("click", () => perform(async () => { if (!repository) await setupCloud(); await refresh(); notice("Данные обновлены."); }));
$("item-form").addEventListener("submit", event => {
  event.preventDefault(); $("item-error").hidden = true;
  perform(async () => {
    requireEdit();
    const timedItem = editingItem?.timer_state && editingItem.timer_state !== "manual" && !editorTimer;
    const completed = editorDuration ? completedInterval() : null;
    const item = { ...editingItem, id: editingItem?.id || crypto.randomUUID(), project_id: $("item-project").value, title: $("item-title").value.trim(), note: $("item-note").value.trim(), kind: editorKind, done: editorKind === "plan" ? editingItem?.done || false : false, started_at: timedItem ? editingItem.started_at : editorKind === "work" ? editorTime("start") : null, ended_at: timedItem ? editingItem.ended_at : completed ? completed.ended_at : editorKind === "work" && !editorTimer ? editorTime("end") : null, created_at: editingItem?.created_at || new Date().toISOString() };
    item.images = [...editorImages];
    if (editorTimer) {
      if (Date.parse(item.started_at) > Date.now()) throw new Error("Начало таймера не может быть в будущем.");
      if (data.items.some(activeTimer)) throw new Error("Сначала завершите текущий таймер.");
      Object.assign(item, { timer_state:"running", elapsed_ms:0, running_since:item.started_at, timer_version:0 });
    }
    if (timedItem) await repository.updateItemDetails(item);
    else await repository.saveItem(item, Boolean(editingItem));
    $("editor").close();
    if (editorTimer || (editingItem?.kind === "plan" && editorKind === "work")) kind = "work";
    try { await refresh(); notice(editorTimer ? "Таймер запущен. Перерывы отмечайте кнопкой «Пауза»." : "Задача сохранена."); }
    catch (error) { notice(`Задача сохранена. Не удалось обновить список: ${errorText(error)}`, true); }
  }, "item-error");
});
$("item-form").addEventListener("paste", event => {
  const clipboard = event.clipboardData;
  const files = Array.from(clipboard?.items || []).filter(item => item.kind === "file" && item.type.startsWith("image/")).map(item => item.getAsFile()).filter(Boolean);
  if (!files.length) files.push(...Array.from(clipboard?.files || []).filter(file => file.type.startsWith("image/")));
  if (!files.length) return;
  event.preventDefault();
  addPhotos(files);
});
$("photo-select").addEventListener("click", () => { if (!busy) $("photo-file").click(); });
$("photo-file").addEventListener("change", () => {
  const files = Array.from($("photo-file").files || []); $("photo-file").value = ""; addPhotos(files);
});
$("photo-viewer").addEventListener("close", () => { $("photo-full").removeAttribute("src"); });
$("project-form").addEventListener("submit", event => {
  event.preventDefault(); $("project-error").hidden = true;
  perform(async () => {
    requireEdit(); const next = { id: editingProject?.id || crypto.randomUUID(), name: $("project-name").value.trim(), created_at: editingProject?.created_at || new Date().toISOString() };
    await repository.saveProject(next, Boolean(editingProject)); $("project-dialog").close(); project = next.id;
    try { await refresh(); notice("Проект сохранён. Теперь можно добавить задачи."); }
    catch (error) { notice(`Проект сохранён. Не удалось обновить список: ${errorText(error)}`, true); }
  }, "project-error");
});
function openLogin() { $("login-error").hidden = true; $("login-dialog").showModal(); }
$("login").addEventListener("click", openLogin);
$("auth-login").addEventListener("click", openLogin);
$("auth-refresh").addEventListener("click", () => perform(async () => {
  if (!client) await setupCloud();
  await refresh();
}));
$("login-dialog").addEventListener("close", () => { $("password").value = ""; });
$("login-form").addEventListener("submit", event => {
  event.preventDefault(); $("login-error").hidden = true;
  perform(async () => {
    const { data: result, error } = await client.auth.signInWithPassword({ email: $("email").value.trim(), password: $("password").value });
    $("password").value = "";
    if (error) throw new Error(error.code === "invalid_credentials" ? "Неверная почта или пароль." : errorText(error));
    setSession(result);
    await refresh();
    $("login-dialog").close(); render(); notice("Вы вошли.");
  }, "login-error");
});
$("logout").addEventListener("click", () => perform(async () => {
  const { error } = await client.auth.signOut(); if (error) throw error;
  setSession(null); notice("Вы вышли. Для доступа к сайту войдите в аккаунт.");
}));
$("export").addEventListener("click", () => {
  if (!ready) return;
  const blob = new Blob([JSON.stringify({ format:"worktime", version:4, exported_at:new Date().toISOString(), ...data }, null, 2)], { type:"application/json" });
  const url = URL.createObjectURL(blob), link = document.createElement("a"); link.href = url; link.download = `worktime-backup-${localInput().slice(0,10)}.json`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
});
$("import").addEventListener("click", () => $("import-file").click());
$("import-file").addEventListener("change", event => {
  const file = event.target.files[0]; event.target.value = ""; if (!file) return;
  perform(async () => { requireEdit(); if (file.size > 10 * 1024 * 1024) throw new Error("Размер копии не должен превышать 10 МБ."); const backup = parseBackup(await file.text()); await repository.import(backup); await refresh(); notice("Копия загружена. Существующие записи сохранены."); });
});
function setSession(session) {
  const nextUser = session?.user?.id || null;
  if (authUser === nextUser) return false;
  authUser = nextUser;
  revision++;
  repository = undefined; owner = null; canEdit = false; ready = false;
  data = { projects: [], items: [], invoices: [] }; project = "all";
  editingItem = null; editingProject = null; editorImages = []; confirmAction = null;
  document.querySelectorAll("dialog[open]").forEach(dialog => {
    if (!nextUser || dialog.id !== "login-dialog") dialog.close();
  });
  for (const id of ["item-form", "project-form", "invoice-form"]) $(id).reset();
  for (const id of ["item-photos", "item-project", "invoice-preview", "project-list"]) $(id).replaceChildren();
  $("search").value = "";
  for (const id of ["timer-title", "timer-project", "timer-clock", "timer-cost", "confirm-text", "invoice-choices"]) $(id).textContent = "";
  $("photo-full").removeAttribute("src");
  notice(""); render();
  return true;
}
async function setupCloud() {
  if (!config.supabaseUrl || !config.supabaseKey) throw new Error("Заполните config.js для облачного хранения. Для локального знакомства откройте ?demo=1.");
  if (!client) await new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.118.0/dist/umd/supabase.js";
    const timeout = setTimeout(() => reject(new Error("Не удалось загрузить модуль входа. Проверьте интернет и перезагрузите страницу.")), 15000);
    script.onload = () => { clearTimeout(timeout); resolve(); }; script.onerror = () => { clearTimeout(timeout); reject(new Error("Не удалось загрузить модуль входа. Перезагрузите страницу.")); }; document.head.append(script);
  });
  client ||= window.supabase.createClient(config.supabaseUrl, config.supabaseKey, { auth: { storageKey:"worktime.auth.v1" } });
  client.auth.onAuthStateChange((_event, next) => {
    if (setSession(next) && authUser) setTimeout(() => {
      if (authUser && !ready && !busy) perform(refresh);
    }, 0);
  });
  const { data: session, error: sessionError } = await client.auth.getSession();
  if (sessionError) throw sessionError;
  setSession(session.session);
}
async function boot() {
  $("today").textContent = new Intl.DateTimeFormat("ru-RU", { timeZone:TIME_ZONE, day:"numeric", month:"long", year:"numeric" }).format(new Date());
  $("today").dateTime = localInput().slice(0,10);
  setBusy(true);
  try { await setupCloud(); await refresh(); }
  catch (error) { render(); notice(errorText(error), true); }
  finally { setBusy(false); }
}
async function autoRefresh() {
  if (!authUser || busy || document.hidden || document.querySelector("dialog[open]")) return;
  await perform(async () => { await refresh(); });
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) autoRefresh(); });
setInterval(autoRefresh, 30000);
setInterval(tickTimer, 1000);
window.addEventListener("storage", event => { if (demo && event.key === "worktime.demo.v1") autoRefresh(); });
boot();
