const API_URL = window.location.origin;

let token = localStorage.getItem('token');
let modal;
let allNotes = [];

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
    token = null;
    location.reload();
}

async function showMainScreen() {
    document.getElementById('auth-screen').style.display = 'none';
    document.getElementById('main-screen').style.display = 'block';
    await loadNotes();
}

async function loadNotes() {
    showLoading(true);
    hideError();

    try {
        const res = await fetch(`${API_URL}/notes/`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });

        if (res.status === 401) {
            logout();
            throw new Error('Сессия истекла. Войдите снова.');
        }
        if (!res.ok) throw new Error('Ошибка загрузки заметок');

        allNotes = await res.json();
        renderNotes(allNotes);
    } catch (error) {
        showError(error.message);
    } finally {
        showLoading(false);
    }
}

function renderNotes(notes) {
    const container = document.getElementById('notes-container');
    container.innerHTML = '';

    if (notes.length === 0) {
        container.innerHTML = '<p class="text-center text-muted col-12">Заметок пока нет. Создайте первую!</p>';
        return;
    }

    notes.forEach(note => {
        container.innerHTML += `
            <div class="col-12 col-md-6 col-lg-4">
                <div class="card note-card h-100">
                    <div class="card-body">
                        <h5 class="card-title">${escapeHtml(note.title)}</h5>
                        <p class="card-text">${escapeHtml(note.content || '')}</p>
                    </div>
                    <div class="card-footer bg-transparent border-0 d-flex justify-content-end gap-2">
                        <button onclick="editNote(${note.id}, '${escapeHtml(note.title)}', '${escapeHtml(note.content || '')}')"
                                class="btn btn-sm btn-outline-primary">Изменить</button>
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
}

function openModal(id = null, title = '', content = '') {
    document.getElementById('note-id').value = id || '';
    document.getElementById('note-title').value = title;
    document.getElementById('note-content').value = content;
    document.getElementById('modalTitle').innerText = id ? 'Редактировать заметку' : 'Новая заметка';
    modal.show();
}

function editNote(id, title, content) {
    openModal(id, title, content);
}

async function saveNote() {
    const id = document.getElementById('note-id').value;
    const title = document.getElementById('note-title').value.trim();
    const content = document.getElementById('note-content').value;

    if (!title) {
        alert('Заголовок обязателен!');
        return;
    }

    try {
        const url = id ? `${API_URL}/notes/${id}` : `${API_URL}/notes/`;
        const method = id ? 'PUT' : 'POST';

        const res = await fetch(url, {
            method: method,
            headers: {
                'Authorization': `Bearer ${token}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ title, content })
        });

        if (!res.ok) throw new Error('Ошибка сохранения');

        modal.hide();
        await loadNotes();
    } catch (error) {
        alert('Ошибка: ' + error.message);
    }
}

async function deleteNote(id) {
    if (!confirm('Удалить заметку?')) return;

    try {
        const res = await fetch(`${API_URL}/notes/${id}`, {
            method: 'DELETE',
            headers: { 'Authorization': `Bearer ${token}` }
        });

        if (!res.ok) throw new Error('Ошибка удаления');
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