"""Регистрация, вход и токен."""
from datetime import timedelta

import pytest

import main


def test_register_and_repeat(client):
    data = {"username": "student", "password": "password1"}
    assert client.post("/register/", json=data).status_code == 201
    assert client.post("/register/", json=data).status_code == 400


def test_password_is_stored_as_hash(client, user):
    with main.SessionLocal() as db:
        saved = db.query(main.User).filter(main.User.username == "student").one()
    assert saved.hashed_password != "password1"
    assert main.verify_password("password1", saved.hashed_password)


def test_login_with_wrong_password(client, user):
    response = client.post("/login/", data={"username": "student", "password": "wrong"})
    assert response.status_code == 401


@pytest.mark.parametrize("path", ["/folders/", "/notes/", "/graph/"])
def test_request_without_token(client, path):
    assert client.get(path).status_code == 401


def test_expired_token(client, user):
    token = main.create_access_token({"sub": "student"}, timedelta(minutes=-1))
    assert client.get("/notes/", headers={"Authorization": f"Bearer {token}"}).status_code == 401
