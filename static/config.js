// Адрес бэкенда (API), когда фронт открыт с GitHub Pages.
// Заполняется на этапе деплоя, например: 'https://notes-api.example.com' (без / в конце).
const BACKEND_URL = '';

// Локально фронт и API работают на одном сервере (uvicorn раздаёт и static/, и API),
// поэтому адрес API совпадает с адресом страницы. На GitHub Pages API находится на другом сервере.
const API_URL = window.location.hostname.endsWith('github.io') && BACKEND_URL
    ? BACKEND_URL
    : window.location.origin;
