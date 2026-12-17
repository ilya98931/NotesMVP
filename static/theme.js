// Темы оформления: «Обсидиан» (тёмная, по умолчанию), «Кварц» (светлая), «Лава» (тёмная тёплая).
// Тема ставится атрибутом data-theme на <html>, цвета для каждой темы заданы переменными в notes-style.css.
// Выбор хранится в localStorage, поэтому одинаков на всех страницах и после перезагрузки.
const THEMES = ['obsidian', 'quartz', 'lava'];

function applyTheme(name) {
    if (!THEMES.includes(name)) name = 'obsidian';
    document.documentElement.dataset.theme = name;
    localStorage.setItem('theme', name);
    document.querySelectorAll('[data-theme-value]').forEach(button => {
        button.setAttribute('aria-pressed', String(button.dataset.themeValue === name));
    });
    // Граф рисуется библиотекой на canvas и не видит CSS-переменные: сообщаем, что его надо перекрасить
    document.dispatchEvent(new CustomEvent('themechange'));
}

document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('[data-theme-value]').forEach(button => {
        button.addEventListener('click', () => applyTheme(button.dataset.themeValue));
    });
    applyTheme(localStorage.getItem('theme'));
});
