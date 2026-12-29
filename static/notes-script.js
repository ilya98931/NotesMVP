let token = localStorage.getItem('token');
let allFolders = []; // папки пользователя: [{id, name, notes_count}]
let currentFolder = null; // открытая папка {id, name}; null - папок нет
let allNotes = []; // заметки открытой папки
let allLinks = []; // свободные связи: [{id, source, target}]
let allEdges = []; // все рёбра графа (и "parent", и "link") из GET /graph/
let currentView = 'list'; // 'list' - карточки, 'graph' - граф связей
let network = null; // объект графа vis-network (создаётся при первом открытии графа)
let graphNodes = null; // узлы графа (vis.DataSet), через них меняем подсветку при поиске

// Заметка, раскрытая для редактирования прямо в списке: null - ни одной, 'new' - новая, число - id заметки
let editingId = null;
// Черновик раскрытой заметки - то, что уже введено. Список карточек перерисовывается целиком
// (поиск, добавление связи), и без черновика введённый текст пропадал бы
let draft = null;

document.addEventListener('DOMContentLoaded', () => {
    // Переключение вкладок вход/регистрация
    document.querySelectorAll('#authTabs [data-tab]').forEach(tab => {
        tab.addEventListener('click', (e) => {
            const button = e.currentTarget;
            document.querySelectorAll('#authTabs [data-tab]').forEach(t => {
                t.classList.toggle('active', t === button);
                t.setAttribute('aria-selected', String(t === button));
            });
            const isLogin = button.dataset.tab === 'login';
            document.getElementById('loginForm').style.display = isLogin ? '' : 'none';
            document.getElementById('registerForm').style.display = isLogin ? 'none' : '';
        });
    });

    //Обработчики форм
    document.getElementById('loginForm').addEventListener('submit', login);
    document.getElementById('registerForm').addEventListener('submit', register);

    //поиск
    document.getElementById('searchInput').addEventListener('input', filterNotes);

    // Окна: форма папки, клик по затемнённому фону закрывает окно
    document.getElementById('folder-form').addEventListener('submit', submitFolderDialog);
    document.querySelectorAll('dialog').forEach(dialog => {
        dialog.addEventListener('click', (e) => {
            if (e.target === dialog) dialog.close(); // клик мимо содержимого окна
        });
    });
    // Окно «Регистрация успешна» закрыли (кнопкой, Esc или кликом мимо) - переходим ко входу
    document.getElementById('register-dialog').addEventListener('close', () => {
        document.querySelector('[data-tab="login"]').click();
        document.getElementById('login-username').value = document.getElementById('registered-name').textContent;
        document.getElementById('login-password').focus();
    });

    //Горячие клавиши для раскрытой заметки. e.code, а не e.key - чтобы Ctrl+S работал и в русской раскладке
    document.addEventListener('keydown', (e) => {
        // Пока открыто окно, клавиши относятся к нему (Esc закрывает окно сам), а не к заметке
        if (editingId === null || document.querySelector('dialog[open]')) return;
        // Esc в раскрытом выпадающем списке закрывает только сам список (фокус в нём стоит на пункте <option>)
        if (e.key === 'Escape' && e.target.tagName !== 'OPTION') {
            closeEditor();
        }
        if (e.ctrlKey && e.code === 'KeyS') {
            e.preventDefault();
            saveNote();
        }
    });

    // Сменили тему - перекрашиваем граф (его цвета задаются в JS, а не в CSS)
    document.addEventListener('themechange', () => {
        if (network && currentView === 'graph') renderGraph();
    });

    // Если токен есть - сразу приложение
    if (token) showMainScreen();
});

//Запрос к API с токеном. При 401 (токен истёк) - выходим из аккаунта
async function apiFetch(path, options = {}) {
    const headers = { 'Authorization': `Bearer ${token}`, ...(options.headers || {}) };
    const res = await fetch(`${API_URL}${path}`, { ...options, headers });

    if (res.status === 401) {
        logout();
        throw new Error('Сессия истекла. Войдите снова.');
    }
    if (!res.ok) {
        // Показываем текст ошибки от сервера (например "получится цикл"), если он есть
        let detail = 'Ошибка запроса';
        try {
            const data = await res.json();
            if (typeof data.detail === 'string') {
                detail = data.detail;
            } else if (Array.isArray(data.detail)) {
                // Ошибка валидации FastAPI (422) приходит списком: [{loc, msg, ...}] - собираем его в строку
                detail = 'Неверные данные: ' + data.detail.map(d => `${d.loc.slice(-1)[0]}: ${d.msg}`).join('; ');
            }
        } catch (_) {}
        throw new Error(detail);
    }
    return res;
}

//авторизация
async function login(e) {
    e.preventDefault();
    hideAuthError();

    const username = document.getElementById('login-username').value;
    const password = document.getElementById('login-password').value;

    try {
        const formData = new URLSearchParams();
        formData.append('username', username);
        formData.append('password', password);

        const res = await fetch(`${API_URL}/login/`, {
            method: 'POST',
            body: formData
        });

        if (!res.ok) throw new Error('Неверный логин или пароль');

        const data = await res.json();
        token = data.access_token;
        localStorage.setItem('token', token);
        showMainScreen();
    } catch (error) {
        showAuthError(error.message);
    }
}

async function register(e) {
    e.preventDefault();
    hideAuthError();

    const username = document.getElementById('reg-username').value;
    const password = document.getElementById('reg-password').value;

    try {
        const res = await fetch(`${API_URL}/register/`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, password })
        });

        if (!res.ok) throw new Error('Пользователь уже существует');

        // Показываем окно; переход ко входу - когда его закроют (обработчик 'close' в DOMContentLoaded)
        document.getElementById('registerForm').reset();
        document.getElementById('registered-name').textContent = username;
        document.getElementById('register-dialog').showModal();
    } catch (error) {
        showAuthError(error.message);
    }
}

function logout() {
    localStorage.removeItem('token');
    localStorage.removeItem('folderId');
    token = null;
    location.reload();
}

// После входа: открываем папку, которая была открыта в прошлый раз, иначе первую
async function showMainScreen() {
    document.getElementById('auth-screen').style.display = 'none';
    document.getElementById('app-screen').style.display = 'block';
    await loadFolders();
    openDefaultFolder();
}

function openDefaultFolder() {
    const savedId = Number(localStorage.getItem('folderId'));
    const folder = allFolders.find(f => f.id === savedId) || allFolders[0];
    if (folder) {
        openFolder(folder.id);
    } else {
        currentFolder = null;
        localStorage.removeItem('folderId');
        document.getElementById('folder-view').style.display = 'none';
        document.getElementById('no-folder').style.display = 'block';
    }
}

//Папки
async function loadFolders() {
    document.getElementById('folders-error').classList.remove('active');
    try {
        const res = await apiFetch('/folders/');
        allFolders = await res.json();
        renderFolders();
    } catch (error) {
        const el = document.getElementById('folders-error');
        el.textContent = error.message;
        el.classList.add('active');
    }
}

const FOLDER_ICON = '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"><path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';
const EDIT_ICON = '<svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>';
const TRASH_ICON = '<svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>';
const CLOSE_ICON = '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';

function renderFolders() {
    const list = document.getElementById('folders-list');
    const totalNotes = allFolders.reduce((sum, f) => sum + f.notes_count, 0);
    document.getElementById('folders-summary').textContent = allFolders.length
        ? `${plural(allFolders.length, 'папка', 'папки', 'папок')} · ${plural(totalNotes, 'заметка', 'заметки', 'заметок')}`
        : '';

    if (allFolders.length === 0) {
        list.innerHTML = '<li class="sidebar-empty">Папок пока нет</li>';
        return;
    }

    // Как и у заметок: в onclick передаём только id, данные берём из allFolders
    list.innerHTML = allFolders.map((folder, i) => {
        const active = currentFolder && currentFolder.id === folder.id;
        const name = escapeHtml(folder.name);
        // У открытой папки - кнопки «Переименовать» и «Удалить»
        const actions = active ? `
            <button type="button" onclick="renameFolder(${folder.id})" class="icon-btn" aria-label="Переименовать папку" title="Переименовать">${EDIT_ICON}</button>
            <button type="button" onclick="deleteFolder(${folder.id})" class="icon-btn danger" aria-label="Удалить папку" title="Удалить">${TRASH_ICON}</button>` : '';
        return `
            <li class="folder-item${active ? ' active' : ''}">
                <button type="button" onclick="openFolder(${folder.id})" class="folder-link folder-c${i % 3}"${active ? ' aria-current="true"' : ''}>
                    ${FOLDER_ICON}
                    <span class="folder-name">${name}</span>
                    <span class="folder-count">${folder.notes_count}</span>
                </button>${actions}
            </li>`;
    }).join('');
}

// Окно папки одно и для создания, и для переименования
let folderDialogId = null; // null - создаём новую папку, число - переименовываем папку с этим id

function createFolder() {
    openFolderDialog(null);
}

function renameFolder(id) {
    openFolderDialog(id);
}

function openFolderDialog(id) {
    folderDialogId = id;
    const folder = id ? allFolders.find(f => f.id === id) : null;
    document.getElementById('folder-dialog-title').textContent = folder ? 'Переименовать папку' : 'Новая папка';
    document.getElementById('folder-dialog-submit').textContent = folder ? 'Сохранить' : 'Создать';
    document.getElementById('folder-dialog-error').classList.remove('active');
    const input = document.getElementById('folder-name');
    input.value = folder ? folder.name : '';
    document.getElementById('folder-dialog').showModal();
    input.select();
}

function closeDialog(id) {
    document.getElementById(id).close();
}

// Окно подтверждения удаления. Возвращает true, если нажали «Удалить».
// text - список кусков: строка выводится как есть, {bold: '...'} - жирным (название папки или заметки).
// Названия вставляются как текст, а не HTML, поэтому теги в названии ничего не сломают
function askDelete(title, text) {
    const dialog = document.getElementById('confirm-dialog');
    document.getElementById('confirm-dialog-title').textContent = title;
    const p = document.getElementById('confirm-dialog-text');
    p.textContent = '';
    text.forEach(part => {
        if (typeof part === 'string') {
            p.append(part);
        } else {
            const b = document.createElement('b');
            b.textContent = part.bold;
            p.append(b);
        }
    });
    dialog.returnValue = ''; // Esc и клик мимо окна не меняют returnValue - считаем это отменой
    dialog.showModal();
    document.getElementById('confirm-dialog-cancel').focus(); // по умолчанию безопасный вариант
    return new Promise(resolve => {
        dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok'), { once: true });
    });
}

// Окно сообщения вместо alert(). Возвращает Promise: он выполнится, когда окно закроют
function showNotice(title, text) {
    const dialog = document.getElementById('notice-dialog');
    document.getElementById('notice-dialog-title').textContent = title;
    document.getElementById('notice-dialog-text').textContent = text;
    if (!dialog.open) dialog.showModal();
    return new Promise(resolve => {
        dialog.addEventListener('close', resolve, { once: true });
    });
}

async function submitFolderDialog(e) {
    e.preventDefault();
    const id = folderDialogId;
    const name = document.getElementById('folder-name').value.trim();
    const errorEl = document.getElementById('folder-dialog-error');

    if (!name) {
        errorEl.textContent = 'Введите название папки';
        errorEl.classList.add('active');
        return;
    }
    const folder = id ? allFolders.find(f => f.id === id) : null;
    if (folder && name === folder.name) { // название не изменилось - просто закрываем
        closeDialog('folder-dialog');
        return;
    }

    try {
        const res = await apiFetch(id ? `/folders/${id}` : '/folders/', {
            method: id ? 'PUT' : 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name })
        });
        closeDialog('folder-dialog');
        await loadFolders();
        if (!id) {
            const created = await res.json();
            openFolder(created.id); // сразу открываем новую папку
        } else if (currentFolder && currentFolder.id === id) {
            currentFolder.name = name;
            document.getElementById('folder-title').textContent = name;
        }
    } catch (error) {
        // Ошибку (например, «такая папка уже есть») показываем прямо в окне, чтобы можно было исправить название
        errorEl.textContent = error.message;
        errorEl.classList.add('active');
    }
}

async function deleteFolder(id) {
    const folder = allFolders.find(f => f.id === id);
    const count = folder.notes_count;
    const text = count
        ? ['Папка ', { bold: folder.name }, ` будет удалена вместе с ${plural(count, 'заметкой', 'заметками', 'заметками')} и их связями. Это нельзя отменить.`]
        : ['Пустая папка ', { bold: folder.name }, ' будет удалена.'];
    if (!(await askDelete('Удалить папку?', text))) return;

    try {
        await apiFetch(`/folders/${id}`, { method: 'DELETE' });
        if (currentFolder && currentFolder.id === id) {
            currentFolder = null;
            localStorage.removeItem('folderId');
        }
        await loadFolders();
        if (!currentFolder) openDefaultFolder();
    } catch (error) {
        showNotice('Не получилось', error.message);
    }
}

// Открыть папку: справа показываются её заметки
async function openFolder(id) {
    const folder = allFolders.find(f => f.id === id);
    currentFolder = { id: folder.id, name: folder.name };
    localStorage.setItem('folderId', folder.id);
    editingId = null;
    draft = null;

    document.getElementById('no-folder').style.display = 'none';
    document.getElementById('folder-view').style.display = 'block';
    document.getElementById('folder-title').textContent = folder.name;
    document.getElementById('folder-count').textContent = plural(folder.notes_count, 'заметка', 'заметки', 'заметок');
    document.getElementById('searchInput').value = '';
    renderFolders();
    await loadNotes();
}

async function loadNotes() {
    if (!currentFolder) return;
    showLoading(true);
    hideError();

    try {
        // Заметки и граф открытой папки (из графа берём свободные связи) загружаем параллельно
        const folderParam = `?folder_id=${currentFolder.id}`;
        const [notesRes, graphRes] = await Promise.all([
            apiFetch(`/notes/${folderParam}`),
            apiFetch(`/graph/${folderParam}`)
        ]);
        allNotes = await notesRes.json();
        const graph = await graphRes.json();
        allEdges = graph.edges;
        allLinks = graph.edges.filter(edge => edge.type === 'link');
        updateFolderCount();
        filterNotes();
        if (currentView === 'graph') renderGraph();
    } catch (error) {
        showError(error.message);
    } finally {
        showLoading(false);
    }
}

// Число заметок открытой папки меняется после создания/удаления - обновляем его и в заголовке, и в списке папок
function updateFolderCount() {
    const folder = allFolders.find(f => f.id === currentFolder.id);
    if (folder) folder.notes_count = allNotes.length;
    document.getElementById('folder-count').textContent = plural(allNotes.length, 'заметка', 'заметки', 'заметок');
    renderFolders();
}

//Вспомогательные функции для связей
function findNote(id) {
    return allNotes.find(note => note.id === id);
}

function getChildren(id) {
    return allNotes.filter(note => note.parent_id === id);
}

// Связи заметки: [{linkId, note}] - вторая заметка связи, в какую бы сторону связь ни была создана
function getLinkedNotes(id) {
    return allLinks
        .filter(link => link.source === id || link.target === id)
        .map(link => ({ linkId: link.id, note: findNote(link.source === id ? link.target : link.source) }))
        .filter(item => item.note);
}

// id всех подзаметок (на любой глубине) - их нельзя выбрать главной, иначе будет цикл
function getDescendantIds(id) {
    const result = [];
    getChildren(id).forEach(child => {
        result.push(child.id, ...getDescendantIds(child.id));
    });
    return result;
}

//Карточки заметок
function renderNotes(notes) {
    const container = document.getElementById('notes-container');
    captureDraft(); // сохраняем введённое в раскрытой заметке до перерисовки

    let html = editingId === 'new' ? editorHtml(null) : '';
    if (notes.length === 0 && editingId !== 'new') {
        html = `<p class="empty">${allNotes.length ? 'Ничего не найдено' : 'Заметок пока нет. Создайте первую!'}</p>`;
    }
    // В onclick передаём только id (число), заметку берём из allNotes - так кавычки и переносы в тексте ничего не ломают
    notes.forEach(note => {
        html += note.id === editingId ? editorHtml(note) : cardHtml(note);
    });
    container.innerHTML = html;

    if (document.getElementById('note-editor')) fillEditor();
}

function cardHtml(note) {
    // Значки связей: главная заметка, число подзаметок и свободных связей
    const parent = note.parent_id ? findNote(note.parent_id) : null;
    const childrenCount = getChildren(note.id).length;
    const linksCount = getLinkedNotes(note.id).length;

    let chips = '';
    if (parent) chips += `<span class="chip">↳ ${escapeHtml(parent.title)}</span>`;
    if (childrenCount) chips += `<span class="chip chip-accent">${plural(childrenCount, 'подзаметка', 'подзаметки', 'подзаметок')}</span>`;
    if (linksCount) chips += `<span class="chip chip-link">${plural(linksCount, 'связь', 'связи', 'связей')}</span>`;

    return `
        <article class="note-card">
            <button type="button" class="note-open" onclick="editNote(${note.id})">
                <span class="note-title">${escapeHtml(note.title)}</span>
                ${note.content ? `<span class="note-text">${escapeHtml(note.content)}</span>` : ''}
                ${chips ? `<span class="chips">${chips}</span>` : ''}
            </button>
        </article>`;
}

// Раскрытая заметка. Значения полей подставляет fillEditor() через .value - так текст не надо экранировать
function editorHtml(note) {
    const isNew = !note;
    const links = isNew
        ? '<p class="hint">Связи можно добавить после сохранения.</p>'
        : `<div id="links-list" class="chips"></div>
           <div class="link-add">
               <label for="link-target" class="visually-hidden">Связать с заметкой</label>
               <select id="link-target" class="input input-dashed"></select>
               <button type="button" onclick="addLink()" class="btn btn-link-soft">Связать</button>
           </div>`;

    return `
        <section id="note-editor" class="note-editor" data-note="${isNew ? 'new' : note.id}" aria-label="${isNew ? 'Новая заметка' : 'Редактирование заметки'}">
            <div class="editor-body">
                <div class="editor-main">
                    <label for="note-title" class="visually-hidden">Заголовок</label>
                    <input type="text" id="note-title" class="editor-title" placeholder="Заголовок заметки">
                    <label for="note-content" class="visually-hidden">Содержание</label>
                    <textarea id="note-content" class="editor-text" rows="8" placeholder="Начните писать…"></textarea>
                </div>
                <div class="editor-side">
                    <div class="field">
                        <label for="note-parent">Главная заметка</label>
                        <select id="note-parent" class="input"></select>
                    </div>
                    <div class="field">
                        <span class="field-label">Связи</span>
                        ${links}
                    </div>
                </div>
            </div>
            <div class="editor-foot">
                ${isNew ? '' : `<button type="button" onclick="deleteNote(${note.id})" class="btn btn-danger-ghost">Удалить</button>`}
                <span class="hint">Ctrl+S сохранить · Esc ${isNew ? 'отменить' : 'свернуть'}</span>
                <button type="button" onclick="closeEditor()" class="btn btn-ghost">${isNew ? 'Отмена' : 'Свернуть'}</button>
                <button type="button" onclick="saveNote()" class="btn btn-primary">Сохранить</button>
            </div>
        </section>`;
}

// Заполнить поля раскрытой заметки: из черновика (если уже что-то вводили) или из самой заметки
function fillEditor() {
    const id = editingId === 'new' ? null : editingId;
    const note = id ? findNote(id) : null;
    const saved = draft && draft.id === editingId ? draft : null;

    document.getElementById('note-title').value = saved ? saved.title : (note ? note.title : '');
    document.getElementById('note-content').value = saved ? saved.content : (note ? (note.content || '') : '');

    // Список "Главная заметка": все заметки, кроме этой и её подзаметок
    const excluded = id ? [id, ...getDescendantIds(id)] : [];
    const parentSelect = document.getElementById('note-parent');
    parentSelect.innerHTML = '<option value="">Нет</option>';
    allNotes
        .filter(n => !excluded.includes(n.id))
        .forEach(n => parentSelect.add(new Option(n.title, n.id)));
    parentSelect.value = saved ? saved.parent : (note && note.parent_id ? note.parent_id : '');

    if (id) renderLinks(id);
}

function captureDraft() {
    const editor = document.getElementById('note-editor');
    if (!editor) return;
    // Черновик нужен, только если на экране та же заметка, что и сейчас раскрыта
    // (а не та, которую только что свернули или сменили на другую)
    const shownId = editor.dataset.note === 'new' ? 'new' : Number(editor.dataset.note);
    if (shownId !== editingId) return;
    draft = {
        id: editingId,
        title: document.getElementById('note-title').value,
        content: document.getElementById('note-content').value,
        parent: document.getElementById('note-parent').value
    };
}

// Раскрыть заметку на месте (из списка, из графа или по клику на связь)
function editNote(id) {
    if (editingId === id) return;
    editingId = id;
    draft = null;
    if (currentView !== 'list') setView('list');
    filterNotes();
    const editor = document.getElementById('note-editor');
    editor.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    document.getElementById('note-title').focus({ preventScroll: true });
}

function newNote() {
    editingId = 'new';
    draft = null;
    if (currentView !== 'list') setView('list');
    filterNotes();
    document.getElementById('note-editor').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    document.getElementById('note-title').focus({ preventScroll: true });
}

function closeEditor() {
    editingId = null;
    draft = null;
    filterNotes();
}

function filterNotes() {
    const query = document.getElementById('searchInput').value.toLowerCase();
    // Раскрытая заметка остаётся на экране, даже если не подходит под поиск
    const filtered = allNotes.filter(note =>
        note.title.toLowerCase().includes(query) || note.id === editingId
    );
    renderNotes(filtered);
    highlightGraph(); // на графе поиск не скрывает узлы, а подсвечивает найденные
}

//Переключение вида: список карточек или граф
function setView(view) {
    currentView = view;
    ['list', 'graph'].forEach(v => {
        const button = document.getElementById(`view-${v}-btn`);
        button.classList.toggle('active', v === view);
        button.setAttribute('aria-pressed', String(v === view));
    });
    document.getElementById('notes-container').style.display = view === 'list' ? '' : 'none';
    // Граф рисуем только когда контейнер виден: vis-network нужен его реальный размер
    document.getElementById('graph-view').style.display = view === 'graph' ? 'block' : 'none';
    if (view === 'graph') renderGraph();
}

//Граф связей (библиотека vis-network)
// Положения узлов, которые расставил пользователь: {id заметки: {x, y}}. Хранятся в браузере (localStorage),
// поэтому после перезагрузки страницы граф выглядит так же. id заметок уникальны, поэтому одна запись на все папки.
function loadSavedPositions() {
    try { return JSON.parse(localStorage.getItem('graphPositions')) || {}; } catch (_) { return {}; }
}

function savePositions() {
    const saved = loadSavedPositions();
    Object.assign(saved, network.getPositions());
    localStorage.setItem('graphPositions', JSON.stringify(saved));
}

// Цвет из текущей темы (переменная CSS), например themeColor('accent')
function themeColor(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim();
}

let graphFolderId = null; // для какой папки граф уже нарисован (чтобы не сбрасывать масштаб внутри одной папки)

function renderGraph() {
    // Где стоят узлы - берём только сохранённое в браузере (сохраняется после раскладки и после каждого перетаскивания).
    // Положения "с экрана" брать нельзя: там есть и узлы, которые ещё ни разу не раскладывались
    const positions = loadSavedPositions();
    // Новые узлы (без сохранённого места) расставляет "физика"; узлы, которые уже стоят на месте, при этом закреплены
    const needsLayout = allNotes.some(note => !positions[note.id]);

    graphNodes = new vis.DataSet(allNotes.map(note => {
        const hasChildren = getChildren(note.id).length > 0;
        const pos = positions[note.id];
        return {
            id: note.id,
            label: note.title,
            title: note.content ? note.content.slice(0, 200) : note.title, // всплывающая подсказка
            size: hasChildren ? 22 : 14, // главные заметки крупнее
            ...(pos ? { x: pos.x, y: pos.y, fixed: needsLayout } : {})
        };
    }));

    const edges = new vis.DataSet(allEdges.map((edge, i) => edge.type === 'parent'
        ? { id: `p${i}`, from: edge.source, to: edge.target, arrows: 'to', color: { color: themeColor('accent') } }
        : { id: `l${i}`, from: edge.source, to: edge.target, dashes: true, color: { color: themeColor('link') } }
    ));

    // Масштаб и сдвиг подгоняем под граф только при открытии папки; дальше вид не трогаем
    const sameFolder = network && graphFolderId === currentFolder.id;
    const view = sameFolder ? { position: network.getViewPosition(), scale: network.getScale() } : null;
    graphFolderId = currentFolder.id;

    const options = {
        nodes: {
            shape: 'square',
            color: { background: themeColor('surface2'), border: themeColor('accent') },
            font: { size: 14, color: themeColor('text'), face: 'Inter, sans-serif' },
            borderWidth: 2
        },
        edges: { width: 2, smooth: false },
        // "Физика" (притяжение/отталкивание узлов) работает только для первой раскладки, потом выключается,
        // иначе перетащенный узел "пружинит" обратно к соседям
        physics: {
            enabled: needsLayout,
            solver: 'forceAtlas2Based',
            stabilization: { iterations: 150, fit: !view }
        },
        interaction: { hover: true, tooltipDelay: 300 }
    };

    if (!network) {
        network = new vis.Network(document.getElementById('graph-container'), { nodes: graphNodes, edges }, options);
        // Клик по узлу раскрывает заметку в списке
        network.on('click', params => {
            if (params.nodes.length) editNote(params.nodes[0]);
        });
        // Узел перетащили - запоминаем, куда
        network.on('dragEnd', params => {
            if (params.nodes.length) savePositions();
        });
        // Первая раскладка закончилась: выключаем физику, снимаем закрепление и запоминаем положения
        network.on('stabilizationIterationsDone', () => {
            network.setOptions({ physics: { enabled: false } });
            graphNodes.update(graphNodes.getIds().map(id => ({ id, fixed: false })));
            savePositions();
        });
    } else {
        // Сначала подставляем новые данные с выключенной физикой, и только потом (если нужно) запускаем раскладку.
        // Если включить физику раньше, vis-network начнёт раскладывать ещё старые узлы
        network.setOptions({ ...options, physics: { ...options.physics, enabled: false } });
        network.setData({ nodes: graphNodes, edges });
        if (needsLayout) {
            network.setOptions({ physics: { enabled: true } });
            network.stabilize(150);
        }
    }

    if (view) {
        network.moveTo({ position: view.position, scale: view.scale, animation: false });
    } else if (!needsLayout) {
        network.fit({ animation: false }); // все узлы уже на своих местах - просто показываем граф целиком
    }
    highlightGraph();
}

// Подсветка узлов, подходящих под поиск; остальные становятся бледными
function highlightGraph() {
    if (!graphNodes) return;
    const query = document.getElementById('searchInput').value.toLowerCase();

    graphNodes.update(allNotes.map(note => {
        const match = query && note.title.toLowerCase().includes(query);
        const faded = query && !match;
        return {
            id: note.id,
            color: match
                ? { background: themeColor('goldBg'), border: themeColor('gold') }
                : faded
                    ? { background: themeColor('surface'), border: themeColor('border') }
                    : { background: themeColor('surface2'), border: themeColor('accent') },
            font: { color: faded ? themeColor('faint') : themeColor('text') }
        };
    }));
}

// Связи раскрытой заметки (ярлычки с крестиком) + выпадающий список "с чем связать"
function renderLinks(id) {
    const linked = getLinkedNotes(id);

    const list = document.getElementById('links-list');
    list.innerHTML = linked.length ? '' : '<span class="hint">Связей пока нет</span>';
    linked.forEach(({ linkId, note }) => {
        list.innerHTML += `
            <span class="link-chip">
                <button type="button" class="chip-open" onclick="editNote(${note.id})">${escapeHtml(note.title)}</button>
                <button type="button" class="icon-btn" onclick="removeLink(${linkId})" aria-label="Удалить связь с «${escapeAttr(note.title)}»">${CLOSE_ICON}</button>
            </span>`;
    });

    // Связать можно с любой заметкой, кроме этой и уже связанных
    const linkedIds = linked.map(item => item.note.id);
    const select = document.getElementById('link-target');
    select.innerHTML = '';
    allNotes
        .filter(n => n.id !== id && !linkedIds.includes(n.id))
        .forEach(n => select.add(new Option(n.title, n.id)));
    select.disabled = select.options.length === 0;
    if (select.disabled) select.add(new Option('Нет заметок для связи', ''));
}

async function addLink() {
    const id = editingId;
    const targetId = Number(document.getElementById('link-target').value);
    if (!id || id === 'new' || !targetId) return;

    try {
        await apiFetch('/links/', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ source_id: id, target_id: targetId })
        });
        await loadNotes(); // список перерисуется, введённый текст сохранится в черновике
    } catch (error) {
        showNotice('Не получилось', error.message);
    }
}

async function removeLink(linkId) {
    try {
        await apiFetch(`/links/${linkId}`, { method: 'DELETE' });
        await loadNotes();
    } catch (error) {
        showNotice('Не получилось', error.message);
    }
}

async function saveNote() {
    if (editingId === null) return;
    const id = editingId === 'new' ? null : editingId;
    const title = document.getElementById('note-title').value.trim();
    const content = document.getElementById('note-content').value;
    const parentValue = document.getElementById('note-parent').value;
    const parent_id = parentValue ? Number(parentValue) : null;

    if (!title) {
        await showNotice('Нужен заголовок', 'Введите заголовок, чтобы сохранить заметку.');
        document.getElementById('note-title').focus();
        return;
    }

    try {
        const path = id ? `/notes/${id}` : '/notes/';
        const method = id ? 'PUT' : 'POST';
        // Новая заметка создаётся в открытой папке; при изменении папка не меняется
        const body = id ? { title, content, parent_id } : { title, content, parent_id, folder_id: currentFolder.id };

        await apiFetch(path, {
            method: method,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });

        editingId = null;
        draft = null;
        await loadNotes();
    } catch (error) {
        showNotice('Не получилось', error.message);
    }
}

async function deleteNote(id) {
    const note = findNote(id);
    const children = getChildren(id).length;
    const links = getLinkedNotes(id).length;
    const text = ['Заметка ', { bold: note ? note.title : '' }, ' будет удалена. Это нельзя отменить.'];
    if (children) text.push(` Подзаметки (${children}) останутся и станут заметками верхнего уровня.`);
    if (links) text.push(` Связи с другими заметками (${links}) удалятся.`);
    if (!(await askDelete('Удалить заметку?', text))) return;

    try {
        await apiFetch(`/notes/${id}`, { method: 'DELETE' });
        if (editingId === id) {
            editingId = null;
            draft = null;
        }
        await loadNotes();
    } catch (error) {
        showNotice('Не получилось', error.message);
    }
}

function showLoading(show) {
    document.getElementById('loading').classList.toggle('active', show);
}

function showError(message) {
    const el = document.getElementById('error-message');
    el.textContent = message;
    el.classList.add('active');
}

function hideError() {
    document.getElementById('error-message').classList.remove('active');
}

function showAuthError(message) {
    const el = document.getElementById('auth-error');
    el.textContent = message;
    el.classList.add('active');
}

function hideAuthError() {
    document.getElementById('auth-error').classList.remove('active');
}

// Число со словом в нужной форме: plural(3, 'заметка', 'заметки', 'заметок') -> "3 заметки"
function plural(n, one, few, many) {
    const mod10 = n % 10;
    const mod100 = n % 100;
    let word = many;
    if (mod10 === 1 && mod100 !== 11) word = one;
    else if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) word = few;
    return `${n} ${word}`;
}

function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

// Для значений атрибутов (aria-label="...") нужно экранировать ещё и кавычки
function escapeAttr(text) {
    return escapeHtml(text).replace(/"/g, '&quot;');
}
