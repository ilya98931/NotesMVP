"""Общая подготовка для автотестов API."""
import os
import sys
import tempfile
from pathlib import Path

# Тесты работают с временной базой, настоящий notes.db не трогают.
# Переменные задаём до импорта main: он читает их сразу при загрузке.
os.environ["DATABASE_URL"] = "sqlite:///" + (Path(tempfile.mkdtemp()) / "test.db").as_posix()
os.environ["SECRET_KEY"] = "test-key"
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import pytest
from fastapi.testclient import TestClient

import main


@pytest.fixture
def client():
    """Клиент API с пустой базой: таблицы создаются заново перед каждым тестом."""
    main.Base.metadata.drop_all(bind=main.engine)
    main.Base.metadata.create_all(bind=main.engine)
    return TestClient(main.app)


def sign_up(client, username):
    """Регистрирует пользователя, входит и возвращает заголовок с токеном."""
    client.post("/register/", json={"username": username, "password": "password1"})
    response = client.post("/login/", data={"username": username, "password": "password1"})
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


@pytest.fixture
def user(client):
    return sign_up(client, "student")


@pytest.fixture
def stranger(client):
    return sign_up(client, "stranger")


@pytest.fixture
def folder(client, user):
    """Папка пользователя student, возвращает её id."""
    return client.post("/folders/", json={"name": "Предметы"}, headers=user).json()["id"]


@pytest.fixture
def add_note(client, user, folder):
    """Функция: создаёт заметку пользователя student и возвращает её id."""
    def _add(title, parent_id=None, folder_id=None):
        response = client.post("/notes/", headers=user, json={
            "title": title, "content": "текст", "parent_id": parent_id, "folder_id": folder_id or folder})
        assert response.status_code == 201
        return response.json()["id"]
    return _add
