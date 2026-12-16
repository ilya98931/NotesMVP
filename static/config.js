// Адрес бэкенда (API), когда фронт открыт с GitHub Pages.
// Бэкенд работает на VPS, HTTPS через Caddy (docker-compose.prod.yml). Без / в конце.
const BACKEND_URL = 'https://notesmvp.duckdns.org';

// Локально фронт и API работают на одном сервере (uvicorn раздаёт и static/, и API),
// поэтому адрес API совпадает с адресом страницы. На GitHub Pages API находится на другом сервере.
const API_URL = window.location.hostname.endsWith('github.io') && BACKEND_URL
    ? BACKEND_URL
    : window.location.origin;
