const API_URL = window.location.origin;

let token = localStorage.getItem('token');
let modal;
let allFolders = []; // папки пользователя: [{id, name, notes_count}]
let currentFolder = null; // открытая папка {id, name}; null - показан экран папок
let allNotes = []; // заметки открытой папки
let allLinks = []; // свободные связи: [{id, source, target}]
let allEdges = []; // все рёбра графа (и "parent", и "link") из GET /graph/
let currentView = 'list'; // 'list' - карточки, 'graph' - граф связей
let network = null; // объект графа vis-network (создаётся при первом открытии графа)
let graphNodes = null; // узлы графа (vis.DataSet), через них меняем подсветку при поиске

document.addEventListener('DOMContentLoaded', () => {
    modal = new bootstrap.Modal(document.getElementById('noteModal'));

    // Переключение вкладок логин/регистрация
    document.querySelectorAll('#authTabs .nav-link').forEach(tab => {
        tab.addEventListener('click', (e) => {
            const button = e.currentTarget;
            document.querySelectorAll('#authTabs .nav-link').forEach(t => t.classList.remove('active'));
            button.classList.add('active');

            if (button.dataset.tab === 'login') {
                document.getElementById('loginForm').style.display = 'block';
                document.getElementById('registerForm').style.display = 'none';
            } else {
                document.getElementById('loginForm').style.display = 'none';
                document.getElementById('registerForm').style.display = 'block';
            }
        });
    });

    //Обработчики форм
    document.getElementById('loginForm').addEventListener('submit', login);
    document.getElementById('registerForm').addEventListener('submit', register);

    //поиск
    document.getElementById('searchInput').addEventListener('input', filterNotes);

    //Горячие клавиши
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && modal._isShown) {
            modal.hide();
        }
        if (e.ctrlKey && e.key === 's' && modal._isShown) {
            e.preventDefault();
            saveNote();
        }
    });

    // Если токен есть - главный экран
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
                detail = 'Неверные данные: ' + data.detail.map(d => `${d.loc.slice(-1)[0]} — ${d.msg}`).join('; ');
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

        alert('Регистрация успешна! Теперь войдите.');
        document.querySelector('[data-tab="login"]').click();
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

// После входа: если была открыта папка - возвращаемся в неё, иначе показываем список папок
async function showMainScreen() {
    document.getElementById('auth-screen').style.display = 'none';
    await loadFolders();

    const savedId = Number(localStorage.getItem('folderId'));
    if (allFolders.some(f => f.id === savedId)) {
        openFolder(savedId);
    } else {
        showFoldersScreen();
    }
}

//Папки
function showFoldersScreen() {
    document.getElementById('main-screen').style.display = 'none';
    document.getElementById('folders-screen').style.display = 'block';
}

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

function renderFolders() {
    const container = document.getElementById('folders-container');
    container.innerHTML = '';

    if (allFolders.length === 0) {
        container.innerHTML = '<p class="text-center text-muted col-12">Папок пока нет. Создайте первую!</p>';
        return;
    }

    // Как и у заметок: в onclick передаём только id, данные берём из allFolders
    allFolders.forEach(folder => {
        container.innerHTML += `
            <div class="col-12 col-md-6 col-lg-4">
                <div class="card note-card folder-card h-100" onclick="openFolder(${folder.id})">
                    <div class="card-body">
                        <h5 class="card-title">${escapeHtml(folder.name)}</h5>
                        <p class="folder-count">Заметок: ${folder.notes_count}</p>
                    </div>
                    <div class="card-footer bg-transparent border-0 d-flex justify-content-end gap-2">
                        <button onclick="event.stopPropagation(); renameFolder(${folder.id})" class="btn btn-sm btn-outline-primary">Переименовать</button>
                        <button onclick="event.stopPropagation(); deleteFolder(${folder.id})" class="btn btn-sm btn-outline-danger">Удалить</button>
                    </div>
                </div>
            </div>
        `;
    });
}

async function createFolder() {
    const name = prompt('Название новой папки:');
    if (name === null || !name.trim()) return;

    try {
        await apiFetch('/folders/', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name })
        });
        await loadFolders();
    } catch (error) {
        alert('Ошибка: ' + error.message);
    }
}

async function renameFolder(id) {
    const folder = allFolders.find(f => f.id === id);
    const name = prompt('Новое название папки:', folder.name);
    if (name === null || !name.trim() || name.trim() === folder.name) return;

    try {
        await apiFetch(`/folders/${id}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name })
        });
        await loadFolders();
    } catch (error) {
        alert('Ошибка: ' + error.message);
    }
}

async function deleteFolder(id) {
    const folder = allFolders.find(f => f.id === id);
    const warning = folder.notes_count
        ? `Удалить папку «${folder.name}»? Вместе с ней удалятся заметки: ${folder.notes_count}. Это нельзя отменить.`
        : `Удалить пустую папку «${folder.name}»?`;
    if (!confirm(warning)) return;

    try {
        await apiFetch(`/folders/${id}`, { method: 'DELETE' });
        await loadFolders();
    } catch (error) {
        alert('Ошибка: ' + error.message);
    }
}

// Открыть папку: дальше работает обычный экран заметок, но только с заметками этой папки
async function openFolder(id) {
    const folder = allFolders.find(f => f.id === id);
    currentFolder = { id: folder.id, name: folder.name };
    localStorage.setItem('folderId', folder.id);

    document.getElementById('folder-title').textContent = folder.name;
    document.getElementById('searchInput').value = '';
    document.getElementById('folders-screen').style.display = 'none';
    document.getElementById('main-screen').style.display = 'block';
    await loadNotes();
}

async function backToFolders() {
    currentFolder = null;
    localStorage.removeItem('folderId');
    showFoldersScreen();
    await loadFolders(); // обновляем счётчики заметок
}

async function loadNotes() {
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
        filterNotes();
        if (currentView === 'graph') renderGraph();
    } catch (error) {
        showError(error.message);
    } finally {
        showLoading(false);
    }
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

function renderNotes(notes) {
    const container = document.getElementById('notes-container');
    container.innerHTML = '';

    if (notes.length === 0) {
        container.innerHTML = '<p class="text-center text-muted col-12">Заметок пока нет. Создайте первую!</p>';
        return;
    }

    notes.forEach(note => {
        // Значки связей: главная заметка, число подзаметок и свободных связей
        const parent = note.parent_id ? findNote(note.parent_id) : null;
        const childrenCount = getChildren(note.id).length;
        const linksCount = getLinkedNotes(note.id).length;

        let relations = '';
        if (parent) relations += `<span class="badge text-bg-light border">↑ ${escapeHtml(parent.title)}</span>`;
        if (childrenCount) relations += `<span class="badge text-bg-light border">Подзаметок: ${childrenCount}</span>`;
        if (linksCount) relations += `<span class="badge text-bg-light border">Связей: ${linksCount}</span>`;

        // В onclick передаём только id (число), заметку берём из allNotes - так кавычки и переносы в тексте ничего не ломают
        container.innerHTML += `
            <div class="col-12 col-md-6 col-lg-4">
                <div class="card note-card h-100">
                    <div class="card-body">
                        <h5 class="card-title">${escapeHtml(note.title)}</h5>
                        ${relations ? `<div class="note-relations">${relations}</div>` : ''}
                        <p class="card-text">${escapeHtml(note.content || '')}</p>
                    </div>
                    <div class="card-footer bg-transparent border-0 d-flex justify-content-end gap-2">
                        <button onclick="editNote(${note.id})" class="btn btn-sm btn-outline-primary">Изменить</button>
                        <button onclick="deleteNote(${note.id})" class="btn btn-sm btn-outline-danger">Удалить</button>
                    </div>
                </div>
            </div>
        `;
    });
}

function filterNotes() {
    const query = document.getElementById('searchInput').value.toLowerCase();
    const filtered = allNotes.filter(note =>
        note.title.toLowerCase().includes(query)
    );
    renderNotes(filtered);
    highlightGraph(); // на графе поиск не скрывает узлы, а подсвечивает найденные
}

//Переключение вида: список карточек или граф
function setView(view) {
    currentView = view;
    document.getElementById('view-list-btn').classList.toggle('active', view === 'list');
    document.getElementById('view-graph-btn').classList.toggle('active', view === 'graph');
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
        ? { id: `p${i}`, from: edge.source, to: edge.target, arrows: 'to', color: { color: '#6c757d' } }
        : { id: `l${i}`, from: edge.source, to: edge.target, dashes: true, color: { color: '#0d6efd' } }
    ));

    // Масштаб и сдвиг подгоняем под граф только при открытии папки; дальше вид не трогаем
    const sameFolder = network && graphFolderId === currentFolder.id;
    const view = sameFolder ? { position: network.getViewPosition(), scale: network.getScale() } : null;
    graphFolderId = currentFolder.id;

    const options = {
        nodes: {
            shape: 'square',
            color: { background: '#6ea8fe', border: '#0d6efd' },
            font: { size: 14, color: '#1a1a1a' }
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
        // Клик по узлу открывает заметку в том же модальном окне, что и в списке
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
                ? { background: '#ffc107', border: '#d39e00' }
                : faded
                    ? { background: '#e9ecef', border: '#ced4da' }
                    : { background: '#6ea8fe', border: '#0d6efd' },
            font: { color: faded ? '#adb5bd' : '#1a1a1a' }
        };
    }));
}

function openModal(id = null) {
    const note = id ? findNote(id) : null;

    document.getElementById('note-id').value = id || '';
    document.getElementById('note-title').value = note ? note.title : '';
    document.getElementById('note-content').value = note ? (note.content || '') : '';
    document.getElementById('modalTitle').innerText = id ? 'Редактировать заметку' : 'Новая заметка';

    // Список "Главная заметка": все заметки, кроме этой и её подзаметок
    const excluded = id ? [id, ...getDescendantIds(id)] : [];
    const parentSelect = document.getElementById('note-parent');
    parentSelect.innerHTML = '<option value="">— нет —</option>';
    allNotes
        .filter(n => !excluded.includes(n.id))
        .forEach(n => parentSelect.add(new Option(n.title, n.id)));
    parentSelect.value = note && note.parent_id ? note.parent_id : '';

    // Связи доступны только у уже сохранённой заметки (нужен её id)
    document.getElementById('links-section').style.display = id ? 'block' : 'none';
    document.getElementById('links-hint').style.display = id ? 'none' : 'block';
    if (id) renderLinks(id);

    modal.show();
}

function editNote(id) {
    openModal(id);
}

// Список связей в модальном окне + выпадающий список "с чем связать"
function renderLinks(id) {
    const linked = getLinkedNotes(id);

    const list = document.getElementById('links-list');
    list.innerHTML = linked.length ? '' : '<li class="text-muted">Связей пока нет</li>';
    linked.forEach(({ linkId, note }) => {
        list.innerHTML += `
            <li>
                <span class="link-title" onclick="editNote(${note.id})">${escapeHtml(note.title)}</span>
                <button type="button" onclick="removeLink(${linkId})" class="btn-close btn-sm" aria-label="Удалить связь"></button>
            </li>
        `;
    });

    // Связать можно с любой заметкой, кроме этой и уже связанных
    const linkedIds = linked.map(item => item.note.id);
    const select = document.getElementById('link-target');
    select.innerHTML = '';
    allNotes
        .filter(n => n.id !== id && !linkedIds.includes(n.id))
        .forEach(n => select.add(new Option(n.title, n.id)));
    select.disabled = select.options.length === 0;
}

async function addLink() {
    const id = Number(document.getElementById('note-id').value);
    const targetId = Number(document.getElementById('link-target').value);
    if (!id || !targetId) return;

    try {
        await apiFetch('/links/', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ source_id: id, target_id: targetId })
        });
        await loadNotes();
        renderLinks(id);
    } catch (error) {
        alert('Ошибка: ' + error.message);
    }
}

async function removeLink(linkId) {
    const id = Number(document.getElementById('note-id').value);

    try {
        await apiFetch(`/links/${linkId}`, { method: 'DELETE' });
        await loadNotes();
        renderLinks(id);
    } catch (error) {
        alert('Ошибка: ' + error.message);
    }
}

async function saveNote() {
    const id = document.getElementById('note-id').value;
    const title = document.getElementById('note-title').value.trim();
    const content = document.getElementById('note-content').value;
    const parentValue = document.getElementById('note-parent').value;
    const parent_id = parentValue ? Number(parentValue) : null;

    if (!title) {
        alert('Заголовок обязателен!');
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

        modal.hide();
        await loadNotes();
    } catch (error) {
        alert('Ошибка: ' + error.message);
    }
}

async function deleteNote(id) {
    if (!confirm('Удалить заметку? Подзаметки останутся, связи с ней удалятся.')) return;

    try {
        await apiFetch(`/notes/${id}`, { method: 'DELETE' });
        await loadNotes();
    } catch (error) {
        alert('Ошибка: ' + error.message);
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

function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}
