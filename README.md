# NotesMVP - заметки со связями и графом

Веб-приложение для текстовых заметок. Заметки хранятся в папках и связываются друг с другом,
связи показываются на графе. Есть регистрация и вход по JWT-токену, интерфейс адаптирован под телефон.

- Сайт: https://ilya98931.github.io/NotesMVP/
- API (Swagger): https://notesmvp.duckdns.org/docs

## Возможности

- Регистрация и вход, каждый пользователь видит только свои данные.
- Папки: создание, переименование, удаление (вместе с заметками). Папки одного уровня.
- Заметки внутри папки: создание, редактирование, удаление, поиск по заголовку.
- Два вида связей между заметками одной папки:
  - главная заметка и подзаметки (дерево);
  - свободные связи между любыми двумя заметками.
- Граф папки: заметки - узлы, связи - линии. Узлы можно расставлять мышью, положение запоминается.

## Стек

- Backend: Python, FastAPI, Uvicorn, SQLAlchemy, SQLite, Pydantic, JWT (python-jose), bcrypt.
- Frontend: HTML, CSS, JavaScript без фреймворков, vis-network (граф).
- Запуск и деплой: Docker, Docker Compose, Caddy (HTTPS), GitHub Actions (автотесты и публикация на GitHub Pages).
- Тесты: pytest, TestClient из FastAPI.

## Запуск на своём компьютере

Нужны Git и один из вариантов: Docker или Python.

```
git clone https://github.com/ilya98931/NotesMVP.git
cd NotesMVP
```

### Вариант 1. Docker

1. Создать файл настроек из примера:
   - Windows: `copy .env.example .env`
   - Linux / macOS: `cp .env.example .env`
2. В файле `.env` заменить `SECRET_KEY` на любую длинную случайную строку.
3. Запустить:
   ```
   docker compose up -d --build
   ```
4. Открыть в браузере http://localhost:8000/notes-app.html

База данных создаётся автоматически в папке `data/`. Остановить: `docker compose down`.

### Вариант 2. Python без Docker

Нужен Python 3.9 или новее (в Docker используется 3.13).

```
python -m venv venv
venv\Scripts\activate          # Windows
source venv/bin/activate       # Linux / macOS
pip install -r requirements.txt
uvicorn main:app --reload --host 0.0.0.0 --port 8000
```

Открыть http://localhost:8000/notes-app.html. База `notes.db` создаётся автоматически в папке проекта.

Файл `.env` для локального запуска не обязателен: без него используется тестовый ключ.
Для настоящего использования ключ нужно задать (см. `.env.example`).

### С телефона

Если телефон и компьютер в одной Wi-Fi сети, откройте на телефоне
`http://<IP компьютера>:8000/notes-app.html`.

## Автотесты

Тесты API лежат в папке `tests/` и работают с временной базой, файл `notes.db` не меняется.

```
pip install -r requirements-dev.txt
python -m pytest
```

GitHub Actions запускает их для каждого pull request и перед каждой публикацией сайта:
если тест не прошёл, новая версия интерфейса не публикуется.

## Настройки (`.env`)

| Переменная | Назначение | По умолчанию |
|---|---|---|
| `SECRET_KEY` | ключ подписи JWT-токенов | тестовый ключ (только для разработки) |
| `ACCESS_TOKEN_EXPIRE_MINUTES` | сколько минут действует вход | 60 |
| `CORS_ORIGINS` | с каких адресов разрешены запросы к API (через запятую) | GitHub Pages и localhost |
| `DATABASE_URL` | путь к базе SQLite | `sqlite:///./notes.db` |
| `DOMAIN` | домен для HTTPS-сертификата (только на сервере) | - |

## API

Документация с возможностью отправлять запросы - `/docs` (Swagger).
Все запросы, кроме регистрации и входа, требуют заголовок `Authorization: Bearer <токен>`.

| Метод | Путь | Описание |
|---|---|---|
| POST | `/register/` | регистрация `{username, password}` |
| POST | `/login/` | вход (form-data `username`, `password`), возвращает токен |
| GET | `/folders/` | список папок с количеством заметок |
| POST | `/folders/` | создать папку `{name}` |
| PUT | `/folders/{id}` | переименовать папку |
| DELETE | `/folders/{id}` | удалить папку вместе с заметками |
| GET | `/notes/?folder_id=` | заметки (все или одной папки) |
| POST | `/notes/` | создать заметку `{title, content, parent_id, folder_id}` |
| PUT | `/notes/{id}` | изменить заметку `{title, content, parent_id}` |
| DELETE | `/notes/{id}` | удалить заметку (подзаметки остаются, связи удаляются) |
| POST | `/links/` | связать две заметки `{source_id, target_id}` |
| DELETE | `/links/{id}` | удалить связь |
| GET | `/graph/?folder_id=` | узлы и связи для графа |

## База данных

| Таблица | Поля |
|---|---|
| `users` | `id`, `username` (уникальное), `hashed_password` |
| `folders` | `id`, `name`, `owner_id` → `users.id`; имя уникально у одного пользователя |
| `notes` | `id`, `title`, `content`, `owner_id` → `users.id`, `folder_id` → `folders.id`, `parent_id` → `notes.id` (главная заметка, может быть пустым) |
| `note_links` | `id`, `source_id` → `notes.id`, `target_id` → `notes.id`, `owner_id` → `users.id`; пара заметок уникальна |

Главная заметка и связи возможны только внутри одной папки. Пароли хранятся в виде bcrypt-хэшей.

## Структура проекта

```
main.py                 backend: модели, схемы, авторизация, эндпоинты
static/                 frontend (раздаётся сервером и публикуется на GitHub Pages)
  notes-app.html        разметка
  notes-script.js       логика интерфейса и работа с API
  notes-style.css       стили
  config.js             адрес API
requirements.txt        зависимости Python
requirements-dev.txt    зависимости для автотестов
tests/                  автотесты API (pytest)
Dockerfile              образ приложения
docker-compose.yml      локальный запуск в Docker
docker-compose.prod.yml запуск на сервере вместе с Caddy (HTTPS)
deploy/Caddyfile        настройки Caddy
.github/workflows/      автотесты и публикация frontend на GitHub Pages
.env.example            пример настроек
```

## Как устроен деплой

- Frontend: при каждом изменении ветки `main` GitHub Actions запускает автотесты и публикует папку `static/` на GitHub Pages.
- Backend: работает на VPS (Ubuntu) в Docker. Перед приложением стоит Caddy, который принимает запросы
  по HTTPS и сам получает сертификат Let's Encrypt. Адрес сервера - бесплатный поддомен DuckDNS.
- Запуск на сервере:
  ```
  docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
  ```
